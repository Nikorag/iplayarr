import { createWriteStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { pipeline } from 'stream/promises';

import { fetchText, HttpStatusError, parseHttpUrl, safeRequest, UrlPolicy, withRetry } from '../../utils/safeHttp';

/**
 * Plain HLS VOD (a finished playlist of unencrypted MPEG-TS segments) is downloaded segment by segment, so that a
 * pause, a restart or a dropped connection continues from the last complete segment instead of from the start.
 * Anything else (live, encrypted, fragmented MP4, byte ranges, separate audio renditions) is left to ffmpeg.
 */

export interface HlsSegment {
    url: string;
    durationSecs: number;
}

export interface HlsPlan {
    segments: HlsSegment[];
    totalSecs: number;
}

export interface HlsRequestOptions {
    policy: UrlPolicy;
    headers?: Record<string, string>;
}

const MAX_SEGMENTS = 30000;
const MAX_PLAYLIST_BYTES = 8 * 1024 * 1024;

export const looksLikeHls = (playback: { url: string; contentType?: string; containerExtension?: string }): boolean => {
    if (/mpegurl/i.test(playback.contentType ?? '')) return true;
    try {
        return new URL(playback.url).pathname.toLowerCase().endsWith('.m3u8');
    } catch {
        return false;
    }
};

const attributes = (line: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const match of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) {
        out[match[1]] = match[3] ?? match[2];
    }
    return out;
};

const resolveUrl = (reference: string, base: string): string => new URL(reference, base).toString();

/** Reads a master playlist and returns the best variant's playlist URL, or undefined if the master isn't simple enough */
export function pickVariant(master: string, base: string): string | undefined {
    const lines = master.split(/\r?\n/).map((line) => line.trim());
    // A separate audio (or subtitle) rendition means the variant alone is not the whole programme
    if (lines.some((line) => /^#EXT-X-MEDIA:/.test(line) && /TYPE=AUDIO/.test(line) && /URI="/.test(line))) return undefined;
    let best: { bandwidth: number; url: string } | undefined;
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
        const uri = lines.slice(i + 1).find((line) => line && !line.startsWith('#'));
        if (!uri) continue;
        const bandwidth = Number(attributes(lines[i]).BANDWIDTH) || 0;
        if (!best || bandwidth > best.bandwidth) best = { bandwidth, url: resolveUrl(uri, base) };
    }
    return best?.url;
}

/** Reads a media playlist. Returns undefined unless it is a finished, unencrypted list of whole MPEG-TS segments. */
export function parseMediaPlaylist(text: string, base: string): HlsPlan | undefined {
    const lines = text.split(/\r?\n/).map((line) => line.trim());
    if (lines[0] !== '#EXTM3U') return undefined;
    if (!lines.includes('#EXT-X-ENDLIST')) return undefined; // live
    if (lines.some((line) => /^#EXT-X-(MAP|BYTERANGE|SESSION-KEY|I-FRAMES-ONLY)/.test(line))) return undefined;
    if (lines.some((line) => /^#EXT-X-KEY:/.test(line) && !/METHOD=NONE/.test(line))) return undefined;

    const segments: HlsSegment[] = [];
    let duration: number | undefined;
    for (const line of lines) {
        if (line.startsWith('#EXTINF:')) {
            duration = parseFloat(line.slice(8));
        } else if (line && !line.startsWith('#')) {
            if (duration === undefined || !Number.isFinite(duration)) return undefined;
            segments.push({ url: resolveUrl(line, base), durationSecs: duration });
            duration = undefined;
            if (segments.length > MAX_SEGMENTS) return undefined;
        }
    }
    if (segments.length === 0) return undefined;
    // Segments that aren't MPEG-TS (e.g. .mp4/.m4s/.aac) can't be joined by simple concatenation
    if (segments.some(({ url }) => /\.(m4s|mp4|m4a|aac|webvtt|vtt)$/i.test(new URL(url).pathname))) return undefined;
    return { segments, totalSecs: segments.reduce((sum, { durationSecs }) => sum + durationSecs, 0) };
}

/** Works out the segments of an HLS playlist URL, or undefined if it is not plain HLS VOD. Never throws for "not suitable". */
export async function planHls(url: string, options: HlsRequestOptions): Promise<HlsPlan | undefined> {
    const read = (target: string) => withRetry(() => fetchText(target, { policy: options.policy, headers: options.headers, maxBytes: MAX_PLAYLIST_BYTES }), { attempts: 3 });
    let text = await read(url);
    let base = url;
    if (/^#EXT-X-STREAM-INF:/m.test(text)) {
        const variant = pickVariant(text, base);
        if (!variant) return undefined;
        parseHttpUrl(variant, options.policy);
        base = variant;
        text = await read(variant);
    }
    const plan = parseMediaPlaylist(text, base);
    // Every segment URL is checked the way any other provider URL is
    plan?.segments.forEach(({ url: segment }) => parseHttpUrl(segment, options.policy));
    return plan;
}

export const segmentFile = (index: number): string => `seg-${String(index).padStart(6, '0')}.ts`;

export interface SegmentProgress {
    done: number;
    total: number;
    bytes: number;
}

/**
 * Downloads every segment into `dir` (4 at a time by default), skipping the ones already there. A segment only gets
 * its final name once it is complete, so whatever is found on a later run can be trusted. Stops quietly (returning
 * false) once `isCancelled` says so; throws if a segment keeps failing.
 */
export async function downloadSegments(
    plan: HlsPlan,
    dir: string,
    options: HlsRequestOptions & {
        concurrency?: number;
        isCancelled: () => boolean;
        onProgress?: (progress: SegmentProgress) => void;
    }
): Promise<boolean> {
    await fs.mkdir(dir, { recursive: true });
    const total = plan.segments.length;
    let done = 0;
    let bytes = 0;
    let next = 0;
    let failure: Error | undefined;

    const existing = async (index: number): Promise<number | undefined> => {
        const stat = await fs.stat(path.join(dir, segmentFile(index))).catch(() => undefined);
        return stat && stat.size > 0 ? stat.size : undefined;
    };

    const fetchOne = async (index: number): Promise<number> => {
        const final = path.join(dir, segmentFile(index));
        const partial = `${final}.part`;
        try {
            const response = await safeRequest(plan.segments[index].url, { policy: options.policy, headers: options.headers, timeoutMs: 30000 });
            if (response.status < 200 || response.status >= 300) {
                response.stream.destroy();
                throw new HttpStatusError(`The provider answered HTTP ${response.status} for a video segment`, response.status);
            }
            await pipeline(response.stream, createWriteStream(partial, { mode: 0o640 }));
            await fs.rename(partial, final);
            return (await fs.stat(final)).size;
        } catch (error) {
            await fs.rm(partial, { force: true });
            throw error;
        }
    };

    const worker = async () => {
        while (!failure && !options.isCancelled()) {
            const index = next++;
            if (index >= total) return;
            try {
                let size = await existing(index);
                if (size === undefined) size = await withRetry(() => fetchOne(index), { attempts: 3, baseDelayMs: 1000 });
                bytes += size;
                done++;
                options.onProgress?.({ done, total, bytes });
            } catch (error: any) {
                failure = error instanceof Error ? error : new Error(String(error));
            }
        }
    };

    await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 4) }, worker));
    if (failure) throw failure;
    return !options.isCancelled();
}

/** The list ffmpeg's concat demuxer reads. Names are our own, so nothing from the provider reaches the file. */
export async function writeConcatList(dir: string, count: number): Promise<string> {
    const file = path.join(dir, 'segments.txt');
    await fs.writeFile(file, Array.from({ length: count }, (_, i) => `file '${segmentFile(i)}'`).join('\n') + '\n');
    return file;
}
