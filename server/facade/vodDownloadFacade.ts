import { ChildProcess } from 'child_process';
import fs from 'fs/promises';
import path from 'path';

import { timestampFile } from '../constants/iPlayarrConstants';
import configService from '../service/configService';
import historyService from '../service/historyService';
import loggingService from '../service/loggingService';
import metricsService from '../service/metricsService';
import queueService from '../service/queueService';
import socketService from '../service/socketService';
import catalogueService from '../service/vod/catalogueService';
import { buildRemuxArgs, classifyFfmpegError, formatEta, probeSubtitleStreams, ProgressTracker, spawnFfmpeg, spawnFfmpegWith, subtitleSuffix } from '../service/vod/ffmpegRunner';
import { downloadSegments, HlsPlan, looksLikeHls, planHls, writeConcatList } from '../service/vod/hlsDownloader';
import { getProvider } from '../service/vod/providers';
import { policyFor } from '../service/vod/providers/policy';
import sourceService from '../service/vod/sourceService';
import vodDownloadService, { namingFor } from '../service/vod/vodDownloadService';
import { outputContainer, resolveInside } from '../service/vod/vodNaming';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { LogLine, LogLineLevel } from '../types/LogLine';
import { QueueEntry } from '../types/QueueEntry';
import { ResolvedPlayback } from '../types/vod/VodTypes';
import { isUnreachableError, scrubMessage } from '../utils/safeHttp';
import { isInsideDirectory, isValidPid } from '../utils/security';
import { copyWithFallbackAsync } from '../utils/Utils';

const MAX_ATTEMPTS = 4;
const RETRY_DELAYS_MS = [5000, 15000, 30000];

/**
 * When a source can't be reached at all, a download waits and tries again without using up its attempts: nothing is
 * wrong with the item, and the usual cause (a VPN or the network dropping) clears by itself. Adjustable so tests are fast.
 */
export const vodRetryPolicy = {
    unreachableDelaysMs: [15000, 30000, 60000, 120000, 300000],
    /** How long a download keeps waiting for an unreachable source before it fails */
    unreachableBudgetMs: 6 * 3600_000,
};

interface SubtitleSidecar {
    index: number;
    file: string;
    suffix: string;
}

type Target = NonNullable<Awaited<ReturnType<typeof catalogueService.getPlayTarget>>>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class VodDownloadFacade {
    /**
     * Carries out a queued VOD job. Returns straight away: the job runs in the background and removes itself from the
     * queue (recording history) when it finishes, fails or is cancelled, exactly as the other download clients do.
     */
    start(pid: string): ChildProcess | undefined {
        this.#run(pid).catch((error) => loggingService.error(pid, `VOD download crashed: ${error?.message ?? error}`));
        return undefined;
    }

    async #run(pid: string): Promise<void> {
        const entry = queueService.getFromQueue(pid);
        if (!entry?.vod) return;
        let secrets: (string | undefined)[] = [];
        try {
            const target = await catalogueService.getPlayTarget(entry.vod.sourceItemId, entry.vod.episodeId);
            if (!target) throw new Error('The source or item no longer exists');
            if (!target.source.enabled) throw new Error('The source has been disabled');
            if (!target.available) throw new Error('The item is no longer offered by the source');
            secrets = [target.source.secret.password, target.source.secret.username, target.source.secret.url];
            if (entry.vod.mode === 'strm') await this.#createStrm(pid, entry, target);
            else await this.#downloadMedia(pid, entry, target);
        } catch (error: any) {
            await this.#fail(pid, scrubMessage(error?.message ?? String(error), secrets));
        }
    }

    // ---- STRM -------------------------------------------------------------------------------------------------

    async #createStrm(pid: string, entry: QueueEntry, target: Target): Promise<void> {
        const strmMode = await configService.getParameter(IplayarrParameter.VOD_STRM_URL);
        let url: string;
        let note: string;
        if (strmMode === 'managed') {
            url = await vodDownloadService.managedPlaybackUrl(entry.vod!.sourceItemId, entry.vod!.episodeId);
            note = 'STRM file created. It points at iPlayarr, which finds the provider\'s current URL each time it is played: iPlayarr must stay reachable.';
        } else {
            // Make sure the source works before promising a pointer to it
            const resolved = await getProvider(target.source.type).resolvePlaybackUrl(target.source, target.target);
            // A URL we only reached through a redirect is generated and likely to expire: keep the original, which
            // the player resolves itself when it plays
            url = resolved.stableUrl;
            note = resolved.temporary
                ? 'STRM file created. The provider redirects to a temporary URL when played, so the file holds the provider\'s own URL, which the player resolves at playback. No media was downloaded.'
                : 'STRM file created. It points at the provider\'s URL: no media was downloaded, and playback needs the provider to stay available.';
        }
        const completeDir = await this.#completeDir();
        const { name, folders } = this.#placement(entry, target);
        const file = resolveInside(completeDir, folders, `${name}.strm`);
        await fs.mkdir(path.dirname(file), { recursive: true });

        const existing = await fs.readFile(file, 'utf-8').catch(() => undefined);
        if (existing?.trim() === url) {
            note = 'A STRM file with this exact link already exists: nothing was changed.';
        } else {
            // Written beside the final name and renamed into place, so a player never reads half a file
            const partial = `${file}.${process.pid}.tmp`;
            try {
                await fs.writeFile(partial, `${url}\n`, { encoding: 'utf-8', mode: 0o640 });
                await fs.rename(partial, file);
            } catch (error) {
                await fs.rm(partial, { force: true });
                throw error;
            }
            if (existing !== undefined) note += ' An existing STRM file with an older link was replaced.';
        }
        entry.vod!.output = path.relative(completeDir, file);
        entry.note = note;
        await this.#succeed(pid, entry);
    }

    // ---- FFmpeg -----------------------------------------------------------------------------------------------

    async #downloadMedia(pid: string, entry: QueueEntry, target: Target): Promise<void> {
        if (!isValidPid(pid)) throw new Error('Invalid download id');
        const provider = getProvider(target.source.type);
        const completeDir = await this.#completeDir();
        const downloadDir = (await configService.getParameter(IplayarrParameter.DOWNLOAD_DIR)) as string;
        if (!downloadDir) throw new Error('DOWNLOAD_DIR is not set. Configure the download directory in Settings.');
        const executable = ((await configService.getParameter(IplayarrParameter.FFMPEG_EXEC)) as string) || 'ffmpeg';
        const { name, folders } = this.#placement(entry, target);

        const workDir = path.join(downloadDir, pid);
        if (!isInsideDirectory(downloadDir, workDir) || path.resolve(workDir) === path.resolve(downloadDir)) {
            throw new Error('Refusing to download outside the download directory');
        }

        let resolved: ResolvedPlayback;
        try {
            resolved = await provider.resolvePlaybackUrl(target.source, target.target);
        } catch (error) {
            if (!isUnreachableError(error)) throw error;
            const again = await this.#waitForSource(pid, entry, target, error);
            if (!again) return; // cancelled while waiting
            resolved = again;
        }
        if (!queueService.getFromQueue(pid)) return; // cancelled while the URL was being resolved
        if (!resolved.acceptsRanges) {
            loggingService.log(pid, 'The provider does not advertise range support: reading the stream from the start, without seeking');
        }
        let container = outputContainer(resolved.containerExtension ?? target.target.containerExtension);
        const finalPath = (extension: string) => resolveInside(completeDir, folders, `${name}.${extension}`);
        if (await fs.stat(finalPath(container.extension)).then(() => true, () => false)) {
            throw new Error(`${path.basename(finalPath(container.extension))} already exists in the complete directory`);
        }

        await fs.mkdir(workDir, { recursive: true });
        await fs.writeFile(path.join(workDir, timestampFile), '');
        const secrets = [target.source.secret.password, target.source.secret.username, target.source.secret.url];
        const outputFile = () => path.join(workDir, `download.${container.extension}`);

        // Plain HLS is fetched segment by segment, so an interruption continues instead of starting again
        if (looksLikeHls(resolved)) {
            const handled = await this.#downloadHls({ pid, entry, target, resolved, workDir, executable, container, completeDir, finalPath, secrets, outputFile });
            if (handled) return;
            loggingService.log(pid, 'This stream is not plain HLS video (live, encrypted or fragmented), so it is downloaded in one go with ffmpeg');
        }

        // Text subtitles inside the source are also saved as SRT files, which is what Sonarr and Radarr import. They are
        // extra outputs of the download itself, so the media is only read once.
        const sidecars = await this.#planSubtitles({ executable, inputUrl: resolved.url, headers: resolved.headers }, pid, workDir);
        if (!queueService.getFromQueue(pid)) {
            // Cancelled while looking for subtitles
            await fs.rm(workDir, { recursive: true, force: true });
            metricsService.recordDownload('cancelled');
            return;
        }
        const MAX_SIDECAR_ATTEMPTS = 2;

        const launch = (attempt: number): void => {
            // A subtitle stream that ffmpeg can't convert must never cost the video, so later attempts go without them
            const withSidecars = attempt <= MAX_SIDECAR_ATTEMPTS ? sidecars : [];
            if (sidecars.length && !withSidecars.length) loggingService.log(pid, 'Giving up on subtitle files so the video can finish');
            const child = spawnFfmpeg({
                executable,
                inputUrl: resolved.url,
                outputFile: outputFile(),
                format: container.format,
                headers: resolved.headers,
                proxy: target.source.config.proxy || undefined,
                subtitles: container.extension === 'mkv',
                subtitleFiles: withSidecars.map(({ index, file }) => ({ index, file })),
            });
            const live = queueService.getFromQueue(pid);
            if (live) live.process = child;
            else child.kill('SIGKILL');

            const tracker = new ProgressTracker(resolved.contentLength, target.item?.durationSecs ?? target.episode?.durationSecs);
            let stderr = '';
            let finished = false;
            child.stdout?.on('data', (data) => {
                const update = tracker.feed(data.toString());
                if (update) queueService.updateQueue(pid, { uuid: pid, ...update });
            });
            child.stderr?.on('data', (data) => {
                stderr = (stderr + data.toString()).slice(-4096);
                const text = scrubMessage(data.toString().trim(), secrets);
                if (text) {
                    loggingService.error(pid, text);
                    const line: LogLine = { level: LogLineLevel.ERROR, id: pid, message: text, timestamp: new Date() };
                    socketService.emit('log', line);
                }
            });
            const settle = async (action: () => Promise<void>) => {
                if (finished) return;
                finished = true;
                await action().catch((error) => loggingService.error(pid, `VOD download bookkeeping failed: ${error?.message ?? error}`));
            };
            child.on('error', (error: NodeJS.ErrnoException) =>
                settle(async () => {
                    const message = error.code === 'ENOENT' ? `ffmpeg was not found at '${executable}'. Install it or set the ffmpeg path in Settings.` : `Could not start ffmpeg: ${error.message}`;
                    await fs.rm(workDir, { recursive: true, force: true });
                    await this.#fail(pid, message);
                })
            );
            child.on('close', (code, signal) =>
                settle(async () => {
                    const current = queueService.getFromQueue(pid);
                    if (!current || signal) {
                        // Cancelled: nothing partial may survive
                        await fs.rm(workDir, { recursive: true, force: true });
                        metricsService.recordDownload('cancelled');
                        if (current) queueService.removeFromQueue(pid);
                        return;
                    }
                    if (code === 0) {
                        const stat = await fs.stat(outputFile()).catch(() => undefined);
                        if (!stat || stat.size === 0) {
                            await fs.rm(workDir, { recursive: true, force: true });
                            return this.#fail(pid, 'ffmpeg finished but produced no file');
                        }
                        return this.#finishFfmpeg(pid, current, outputFile(), finalPath(container.extension), completeDir, workDir, attempt <= MAX_SIDECAR_ATTEMPTS ? sidecars : []);
                    }

                    const failure = classifyFfmpegError(stderr, secrets);
                    if (failure.unreachable) {
                        // Wait for the source to come back, then carry on with the same attempt: this was not the download's fault
                        let again: ResolvedPlayback | undefined;
                        try {
                            again = await this.#waitForSource(pid, current, target, new Error(failure.message));
                        } catch (error: any) {
                            await fs.rm(workDir, { recursive: true, force: true });
                            return this.#fail(pid, scrubMessage(`${error?.message ?? error}`, secrets));
                        }
                        if (!again) {
                            // Cancelled while waiting. A new download of the same item may own the folder by now.
                            if (!queueService.getFromQueue(pid)) await fs.rm(workDir, { recursive: true, force: true });
                            metricsService.recordDownload('cancelled');
                            return;
                        }
                        resolved = again;
                        await fs.rm(outputFile(), { force: true });
                        launch(attempt);
                        return;
                    }
                    if (attempt < MAX_ATTEMPTS && failure.retryable) {
                        loggingService.log(pid, `Download interrupted (attempt ${attempt} of ${MAX_ATTEMPTS}): ${failure.message.split('\n').pop()}. Retrying.`);
                        await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
                        if (!queueService.getFromQueue(pid)) {
                            await fs.rm(workDir, { recursive: true, force: true });
                            metricsService.recordDownload('cancelled');
                            return;
                        }
                        try {
                            await fs.rm(outputFile(), { force: true });
                            // Tokens expire and redirect URLs are temporary: ask the provider again
                            if (failure.authExpired || attempt > 1) resolved = await provider.resolvePlaybackUrl(target.source, target.target);
                            if (failure.containerProblem && container.extension === 'mp4') container = outputContainer('mkv');
                            if (!queueService.getFromQueue(pid)) {
                                await fs.rm(workDir, { recursive: true, force: true });
                                return;
                            }
                            launch(attempt + 1);
                            return;
                        } catch (error: any) {
                            await fs.rm(workDir, { recursive: true, force: true });
                            return this.#fail(pid, scrubMessage(`${error?.message ?? error}`, secrets));
                        }
                    }
                    await fs.rm(workDir, { recursive: true, force: true });
                    await this.#fail(pid, failure.authExpired ? `The provider refused access (credentials or token expired): ${failure.message}` : failure.message);
                })
            );
        };
        launch(1);
    }

    /**
     * Downloads a plain HLS stream segment by segment (see hlsDownloader) and joins the segments with ffmpeg.
     * Returns false, having done nothing, if the stream isn't suitable and ffmpeg should take it as a whole.
     * Segments stay in the work folder until the download finishes or is cancelled, so a retry, or the same download
     * queued again after a restart, carries on from the last complete segment.
     */
    async #downloadHls(job: {
        pid: string;
        entry: QueueEntry;
        target: Target;
        resolved: ResolvedPlayback;
        workDir: string;
        executable: string;
        container: { extension: string; format: string };
        completeDir: string;
        finalPath: (extension: string) => string;
        secrets: (string | undefined)[];
        outputFile: () => string;
    }): Promise<boolean> {
        const { pid, entry, target, workDir, executable, container, completeDir, secrets } = job;
        let { resolved } = job;
        const provider = getProvider(target.source.type);
        const policy = await policyFor(target.source);
        const cancelled = () => queueService.getFromQueue(pid) !== entry;
        const onCancelled = async () => {
            // A new download of the same item may have been queued since, and owns the folder now
            if (!queueService.getFromQueue(pid)) await fs.rm(workDir, { recursive: true, force: true });
            metricsService.recordDownload('cancelled');
        };

        let plan: HlsPlan | undefined;
        try {
            plan = await planHls(resolved.url, { policy, headers: resolved.headers });
        } catch (error: any) {
            loggingService.log(pid, `Could not read the HLS playlist (${scrubMessage(error?.message ?? String(error), secrets)})`);
        }
        if (!plan) return false;

        // Segments left by an earlier run only count if they belong to this very stream
        const signature = JSON.stringify({ count: plan.segments.length, secs: Math.round(plan.totalSecs) });
        const signatureFile = path.join(workDir, 'stream.json');
        const sameStream = async (expected: string) => (await fs.readFile(signatureFile, 'utf-8').catch(() => '')) === expected;
        if (!(await sameStream(signature))) {
            const leftovers = (await fs.readdir(workDir).catch(() => [])).filter((name) => /^seg-\d+\.ts(\.part)?$/.test(name));
            await Promise.all(leftovers.map((name) => fs.rm(path.join(workDir, name), { force: true })));
            await fs.writeFile(signatureFile, signature);
        } else {
            const kept = (await fs.readdir(workDir)).filter((name) => /^seg-\d+\.ts$/.test(name)).length;
            if (kept) loggingService.log(pid, `Continuing from ${kept} of ${plan.segments.length} segments already downloaded`);
        }

        let lastBytes = 0;
        let lastTime = Date.now();
        let speedMBps = 0;
        const onProgress = ({ done, total, bytes }: { done: number; total: number; bytes: number }) => {
            const now = Date.now();
            if (now - lastTime >= 1000 || done === total) {
                const instant = bytes > lastBytes ? (bytes - lastBytes) / 1048576 / ((now - lastTime) / 1000) : 0;
                speedMBps = speedMBps ? speedMBps * 0.7 + instant * 0.3 : instant;
                lastBytes = bytes;
                lastTime = now;
            }
            const sizeMB = done ? ((bytes / done) * total) / 1048576 : undefined;
            const update: Partial<QueueEntry['details'] & object> = { speed: Math.max(0, speedMBps), progress: Math.min(99, Math.round((done / total) * 990) / 10) };
            if (sizeMB) {
                update.size = sizeMB;
                update.sizeLeft = sizeMB * (1 - done / total);
                if (speedMBps > 0.001) update.eta = formatEta(update.sizeLeft / speedMBps);
            }
            queueService.updateQueue(pid, { uuid: pid, ...update });
        };

        for (let attempt = 1; ; attempt++) {
            try {
                const finished = await downloadSegments(plan, workDir, { policy, headers: resolved.headers, isCancelled: cancelled, onProgress });
                if (!finished) {
                    await onCancelled();
                    return true;
                }
                break;
            } catch (error: any) {
                if (cancelled()) {
                    await onCancelled();
                    return true;
                }
                const message = scrubMessage(error?.message ?? String(error), secrets);
                if (attempt >= MAX_ATTEMPTS) {
                    // The segments stay (until the stale folder clean-up), so queueing it again carries on
                    await this.#fail(pid, message);
                    return true;
                }
                loggingService.log(pid, `Download interrupted (attempt ${attempt} of ${MAX_ATTEMPTS}): ${message}. Retrying from the last complete segment.`);
                await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
                if (cancelled()) {
                    await onCancelled();
                    return true;
                }
                try {
                    // Tokens expire and CDNs change: ask the provider again, and keep the segments only if it is the same stream
                    resolved = await provider.resolvePlaybackUrl(target.source, target.target);
                    const fresh = await planHls(resolved.url, { policy, headers: resolved.headers });
                    if (!fresh || JSON.stringify({ count: fresh.segments.length, secs: Math.round(fresh.totalSecs) }) !== signature) {
                        throw new Error('The provider now serves a different stream than the one being downloaded');
                    }
                    plan = fresh;
                } catch (reason: any) {
                    await fs.rm(workDir, { recursive: true, force: true });
                    await this.#fail(pid, scrubMessage(reason?.message ?? String(reason), secrets));
                    return true;
                }
            }
        }

        // All segments are here: join them. This needs no network, so it can't be interrupted by the provider.
        queueService.updateQueue(pid, { uuid: pid, progress: 99.5 });
        const listFile = await writeConcatList(workDir, plan.segments.length);
        const output = job.outputFile();
        const child = spawnFfmpegWith(executable, buildRemuxArgs({ listFile, outputFile: output, format: container.format }));
        const live = queueService.getFromQueue(pid);
        if (live === entry) live.process = child;
        else child.kill('SIGKILL');
        let stderr = '';
        child.stderr?.on('data', (data) => (stderr = (stderr + data.toString()).slice(-4096)));
        child.stdout?.resume();
        await new Promise<void>((resolve) => {
            let settled = false;
            const settle = async (action: () => Promise<void>) => {
                if (settled) return;
                settled = true;
                await action().catch((error) => loggingService.error(pid, `VOD download bookkeeping failed: ${error?.message ?? error}`));
                resolve();
            };
            child.on('error', (error: NodeJS.ErrnoException) =>
                settle(async () => {
                    const message = error.code === 'ENOENT' ? `ffmpeg was not found at '${executable}'. Install it or set the ffmpeg path in Settings.` : `Could not start ffmpeg: ${error.message}`;
                    await fs.rm(workDir, { recursive: true, force: true });
                    await this.#fail(pid, message);
                })
            );
            child.on('close', (code, signal) =>
                settle(async () => {
                    const current = queueService.getFromQueue(pid);
                    if (!current || signal) {
                        await onCancelled();
                        if (current) queueService.removeFromQueue(pid);
                        return;
                    }
                    const stat = code === 0 ? await fs.stat(output).catch(() => undefined) : undefined;
                    if (stat && stat.size > 0) {
                        return this.#finishFfmpeg(pid, current, output, job.finalPath(container.extension), completeDir, workDir);
                    }
                    const failure = classifyFfmpegError(stderr, secrets);
                    await fs.rm(workDir, { recursive: true, force: true });
                    await this.#fail(pid, code === 0 ? 'ffmpeg finished but produced no file' : `Could not join the downloaded segments: ${failure.message}`);
                })
            );
        });
        return true;
    }

    /**
     * Waits, without using up any retries, until the source can be reached again, and returns a fresh playback URL.
     * Returns undefined if the download was cancelled meanwhile; throws if the source stays away for too long or
     * fails in some other way. The source's health in Settings shows the problem and the next attempt.
     */
    async #waitForSource(pid: string, entry: QueueEntry, target: Target, cause: unknown): Promise<ResolvedPlayback | undefined> {
        const { source } = target;
        const provider = getProvider(source.type);
        const secrets = [source.secret.password, source.secret.username, source.secret.url];
        const reason = scrubMessage((cause as Error)?.message ?? String(cause), secrets).split('\n').pop() ?? 'unreachable';
        const started = Date.now();
        const sleepWhileQueued = async (ms: number): Promise<boolean> => {
            for (let waited = 0; waited < ms; waited += 250) {
                if (queueService.getFromQueue(pid) !== entry) return false;
                await sleep(Math.min(250, ms - waited));
            }
            return queueService.getFromQueue(pid) === entry;
        };

        loggingService.log(pid, `'${source.name}' can't be reached (${reason}). Waiting for it to come back; this does not use up retries.`);
        const markSource = (ok: boolean, message?: string) =>
            sourceService.markSync(source.id, { connectionStatus: ok ? 'ok' : 'error', lastError: ok ? null : message }).catch(() => undefined);
        try {
            for (let n = 0; ; n++) {
                const delay = vodRetryPolicy.unreachableDelaysMs[Math.min(n, vodRetryPolicy.unreachableDelaysMs.length - 1)];
                const next = new Date(Date.now() + delay).toLocaleTimeString();
                entry.note = `'${source.name}' can't be reached. Trying again at ${next}.`;
                await markSource(false, `Unreachable while downloading: ${reason}. Next attempt at ${next}.`);
                queueService.updateQueue(pid, {});
                if (!(await sleepWhileQueued(delay))) return undefined;
                if (Date.now() - started > vodRetryPolicy.unreachableBudgetMs) {
                    throw new Error(`'${source.name}' stayed unreachable for ${Math.round(vodRetryPolicy.unreachableBudgetMs / 3600_000)} hours: ${reason}`);
                }
                try {
                    const resolved = await provider.resolvePlaybackUrl(source, target.target);
                    loggingService.log(pid, `'${source.name}' is reachable again. Resuming.`);
                    await markSource(true);
                    return queueService.getFromQueue(pid) === entry ? resolved : undefined;
                } catch (error) {
                    if (!isUnreachableError(error)) throw error;
                }
            }
        } finally {
            delete entry.note;
            queueService.updateQueue(pid, {});
        }
    }

    async #finishFfmpeg(pid: string, entry: QueueEntry, produced: string, finalFile: string, completeDir: string, workDir: string, sidecars: SubtitleSidecar[] = []): Promise<void> {
        const partial = `${finalFile}.part`;
        try {
            await fs.mkdir(path.dirname(finalFile), { recursive: true });
            if (await fs.stat(finalFile).then(() => true, () => false)) {
                throw new Error(`${path.basename(finalFile)} already exists in the complete directory`);
            }
            // Copied under a temporary name and renamed, so the complete directory never holds a half-written video
            await copyWithFallbackAsync(produced, partial);
            await fs.rename(partial, finalFile);
        } catch (error: any) {
            await fs.rm(partial, { force: true });
            await fs.rm(workDir, { recursive: true, force: true });
            return this.#fail(pid, error?.message ?? String(error));
        }
        await this.#placeSubtitles(pid, sidecars, finalFile);
        await fs.rm(workDir, { recursive: true, force: true });
        entry.vod!.output = path.relative(completeDir, finalFile);
        await this.#succeed(pid, entry);
    }

    /** Which of the source's subtitle streams will be written out, and under what name. Never fails the download. */
    async #planSubtitles(input: { executable: string; inputUrl: string; headers?: Record<string, string> }, pid: string, workDir: string): Promise<SubtitleSidecar[]> {
        try {
            // The probe is the queue entry's process while it runs, so cancelling stops it like a download
            const streams = await probeSubtitleStreams({ ...input, outputFile: '', format: '', subtitles: false }, (child) => {
                const live = queueService.getFromQueue(pid);
                if (live) live.process = child;
                else child.kill('SIGKILL');
            });
            const used = new Set<string>();
            return streams.map((stream, n) => ({ index: stream.index, file: path.join(workDir, `subtitle-${n}.srt`), suffix: subtitleSuffix(stream, used) }));
        } catch (error: any) {
            loggingService.log(pid, `Could not look for subtitles: ${error?.message ?? error}`);
            return [];
        }
    }

    /** Moves the SRT files beside the finished video as `<video name>.<language>[.sdh].srt`. A problem is logged, never fatal. */
    async #placeSubtitles(pid: string, sidecars: SubtitleSidecar[], finalFile: string): Promise<void> {
        const base = finalFile.slice(0, finalFile.length - path.extname(finalFile).length);
        for (const { file, suffix } of sidecars) {
            const target = `${base}.${suffix}.srt`;
            try {
                const stat = await fs.stat(file).catch(() => undefined);
                if (!stat || stat.size === 0) continue;
                if (await fs.stat(target).then(() => true, () => false)) continue;
                const partial = `${target}.part`;
                await copyWithFallbackAsync(file, partial);
                await fs.rename(partial, target);
            } catch (error: any) {
                loggingService.log(pid, `Could not save subtitles '${suffix}': ${error?.message ?? error}`);
            }
        }
    }

    /** Web UI downloads go into media-server folders; Sonarr/Radarr grabs are flat, named as the release they were told about */
    #placement(entry: QueueEntry, target: Target): { name: string; folders: string[] } {
        return entry.vod?.arr ? { name: entry.nzbName, folders: [] } : namingFor(target);
    }

    // ---- lifecycle --------------------------------------------------------------------------------------------

    async #completeDir(): Promise<string> {
        const dir = (await configService.getParameter(IplayarrParameter.COMPLETE_DIR)) as string;
        if (!dir) throw new Error('COMPLETE_DIR is not set. Configure the completed directory in Settings.');
        return dir;
    }

    async #succeed(pid: string, entry: QueueEntry): Promise<void> {
        await historyService.addHistory(entry);
        metricsService.recordDownload('completed');
        loggingService.log(pid, `Finished '${entry.nzbName}'${entry.vod?.output ? ` -> ${entry.vod.output}` : ''}`);
        queueService.removeFromQueue(pid);
    }

    async #fail(pid: string, message: string): Promise<void> {
        const entry = queueService.getFromQueue(pid);
        loggingService.error(pid, `VOD download failed: ${message}`);
        if (entry) {
            await Promise.resolve(historyService.addFailure(entry, message)).catch((error) => loggingService.error(pid, `Could not record the failure: ${error}`));
            metricsService.recordDownload('failed', message);
        }
        queueService.removeFromQueue(pid);
    }
}

export default new VodDownloadFacade();
