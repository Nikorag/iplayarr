import { ChildProcess, spawn } from 'child_process';

import { DownloadDetails } from '../../types/DownloadDetails';
import { scrubMessage } from '../../utils/safeHttp';

export interface FfmpegJob {
    executable: string;
    inputUrl: string;
    outputFile: string;
    format: string;
    headers?: Record<string, string>;
    userAgent?: string;
    /** Keep subtitle tracks (only sensible for Matroska) */
    subtitles: boolean;
}

/** Argument array only: nothing from a playlist or provider is ever interpreted by a shell */
export function buildFfmpegArgs(job: FfmpegJob): string[] {
    const headerBlock = Object.entries(job.headers ?? {})
        .filter(([name, value]) => /^[A-Za-z0-9-]+$/.test(name) && !/[\r\n]/.test(value))
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('');
    return [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats',
        '-progress', 'pipe:1',
        // Only ever speak http(s): no file:, concat:, data: or other protocols a hostile playlist could name
        '-protocol_whitelist', 'http,https,tcp,tls,crypto',
        '-user_agent', job.userAgent ?? 'iPlayarr',
        ...(headerBlock ? ['-headers', headerBlock] : []),
        // Survive dropped connections and servers that close idle sockets
        '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '10',
        '-rw_timeout', '30000000',
        '-i', job.inputUrl,
        '-map', '0:v?', '-map', '0:a?', ...(job.subtitles ? ['-map', '0:s?'] : []),
        // Copy the original streams: no transcoding, no quality loss, almost no CPU
        '-c', 'copy', ...(job.subtitles ? ['-c:s', 'copy'] : []),
        '-f', job.format,
        '-y', job.outputFile,
    ];
}

/** Joins downloaded MPEG-TS segments (named in a concat list) into the output container, copying the streams. No network. */
export function buildRemuxArgs(job: { listFile: string; outputFile: string; format: string; subtitles?: boolean }): string[] {
    return [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats',
        // Local files only: the list is written by iPlayarr and names nothing but its own segments
        '-protocol_whitelist', 'file,crypto',
        // Streams in MPEG-TS can need more than the default look at the start to learn their parameters
        '-probesize', '50M', '-analyzeduration', '30M',
        '-f', 'concat', '-safe', '1', '-i', job.listFile,
        '-map', '0:v?', '-map', '0:a?', ...(job.subtitles ? ['-map', '0:s?'] : []),
        '-c', 'copy',
        '-f', job.format,
        '-y', job.outputFile,
    ];
}

export class ProgressTracker {
    private values: Record<string, string> = {};
    private lastBytes = 0;
    private lastTime = Date.now();
    private speedMBps = 0;

    constructor(
        private readonly totalBytes?: number,
        private readonly durationSecs?: number
    ) {}

    /** Feeds raw `-progress` output; returns an update whenever a full block (ending in progress=...) has arrived */
    feed(text: string): Partial<DownloadDetails> | undefined {
        let update: Partial<DownloadDetails> | undefined;
        for (const line of text.split(/\r?\n/)) {
            const eq = line.indexOf('=');
            if (eq < 1) continue;
            this.values[line.slice(0, eq)] = line.slice(eq + 1).trim();
            if (line.startsWith('progress=')) update = this.snapshot(line.endsWith('end'));
        }
        return update;
    }

    private snapshot(done: boolean): Partial<DownloadDetails> {
        const bytes = Number(this.values.total_size);
        const outSecs = Number(this.values.out_time_us ?? this.values.out_time_ms) / 1_000_000;
        const now = Date.now();
        if (Number.isFinite(bytes) && now > this.lastTime) {
            const instant = (bytes - this.lastBytes) / 1048576 / ((now - this.lastTime) / 1000);
            this.speedMBps = this.speedMBps ? this.speedMBps * 0.7 + instant * 0.3 : instant;
            this.lastBytes = bytes;
            this.lastTime = now;
        }
        let progress: number | undefined;
        if (this.totalBytes && Number.isFinite(bytes)) progress = (bytes / this.totalBytes) * 100;
        else if (this.durationSecs && Number.isFinite(outSecs)) progress = (outSecs / this.durationSecs) * 100;
        progress = done ? 100 : progress == null ? undefined : Math.min(99.9, Math.max(0, progress));

        const sizeMB = this.totalBytes ? this.totalBytes / 1048576 : undefined;
        const details: Partial<DownloadDetails> = { speed: Math.max(0, this.speedMBps) };
        if (progress != null) {
            details.progress = Math.round(progress * 10) / 10;
            if (sizeMB) {
                details.size = sizeMB;
                details.sizeLeft = sizeMB * (1 - progress / 100);
                if (this.speedMBps > 0.001) details.eta = formatEta(details.sizeLeft / this.speedMBps);
            } else if (this.durationSecs && Number.isFinite(outSecs) && Number(this.values.speed?.replace('x', '')) > 0) {
                details.eta = formatEta((this.durationSecs - outSecs) / Number(this.values.speed.replace('x', '')));
            }
        }
        return details;
    }
}

export const formatEta = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    const total = Math.round(seconds);
    return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

export interface FfmpegFailure {
    message: string;
    /** The server refused us (expired token, revoked login): a fresh URL may help */
    authExpired: boolean;
    /** The output container cannot hold these streams: Matroska might */
    containerProblem: boolean;
    retryable: boolean;
}

export function classifyFfmpegError(stderr: string, secrets: (string | undefined)[] = []): FfmpegFailure {
    const text = scrubMessage(stderr.trim().split('\n').slice(-6).join('\n'), secrets);
    const authExpired = /\b(401|403)\b|unauthori[sz]ed|forbidden|\b410\b|gone/i.test(stderr);
    const containerProblem = /could not find tag for codec|codec not currently supported in container|not supported in container|only one video|invalid data found when processing input.*mp4/i.test(stderr);
    const permanent = /\b404\b|not found|no such file|protocol not found|unsupported protocol|invalid argument/i.test(stderr) && !authExpired;
    return { message: text || 'ffmpeg failed without saying why', authExpired, containerProblem, retryable: !permanent };
}

/** Starts ffmpeg; the caller wires up output and completion */
export function spawnFfmpeg(job: FfmpegJob): ChildProcess {
    return spawn(job.executable, buildFfmpegArgs(job), { stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Starts ffmpeg with ready-made arguments */
export function spawnFfmpegWith(executable: string, args: string[]): ChildProcess {
    return spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}
