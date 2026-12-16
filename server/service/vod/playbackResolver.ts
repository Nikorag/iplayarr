import { ResolvedPlayback } from '../../types/vod/VodTypes';
import { HttpStatusError, redactUrl, safeRequest, UrlPolicy } from '../../utils/safeHttp';

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/x-m4v': 'mp4',
    'video/quicktime': 'mov',
    'video/x-matroska': 'mkv',
    'video/webm': 'webm',
    'video/mp2t': 'ts',
    'video/x-msvideo': 'avi',
    'video/mpeg': 'mpg',
    'video/x-flv': 'flv',
    'application/vnd.apple.mpegurl': 'm3u8',
    'application/x-mpegurl': 'm3u8',
    'audio/mpegurl': 'm3u8',
};

const sameOrigin = (a: string, b: string): boolean => {
    try {
        return new URL(a).origin === new URL(b).origin;
    } catch {
        return false;
    }
};

export const extensionFromUrl = (url: string): string | undefined => {
    try {
        return /\.([A-Za-z0-9]{2,5})$/.exec(new URL(url).pathname)?.[1].toLowerCase();
    } catch {
        return undefined;
    }
};

/**
 * Works out what URL can be fetched right now for a provider's playback URL, without assuming anything about the
 * provider: HEAD is never used (405 is common), redirects are followed and checked hop by hop, and a one byte range
 * request is made so we learn about range support and the total size without downloading anything.
 *
 * The original URL is returned as `stableUrl`. If getting to the media took a redirect, the resolved URL is marked
 * temporary: it is what a downloader should use this minute, never what a STRM file should keep.
 */
export async function resolveHttpPlayback(
    originalUrl: string,
    options: { policy: UrlPolicy; headers?: Record<string, string>; timeoutMs?: number; containerHint?: string }
): Promise<ResolvedPlayback> {
    const response = await safeRequest(originalUrl, {
        policy: options.policy,
        headers: { ...(options.headers ?? {}), Range: 'bytes=0-0' },
        timeoutMs: options.timeoutMs ?? 20000,
    });
    response.stream.destroy();

    if (response.status === 401 || response.status === 403) {
        throw new HttpStatusError('The provider rejected the credentials or the access token has expired', response.status);
    }
    if (response.status === 404 || response.status === 410) {
        throw new HttpStatusError('The provider no longer has this media', response.status);
    }
    if (response.status >= 400) {
        throw new HttpStatusError(`The provider answered HTTP ${response.status} for ${redactUrl(originalUrl)}`, response.status);
    }

    const contentType = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (contentType && /^(text\/html|application\/json|text\/plain)$/.test(contentType)) {
        throw new HttpStatusError('The provider returned a web page or error message instead of media', 502);
    }
    const range = /\/(\d+)$/.exec(response.headers['content-range'] ?? '');
    const length = range ? Number(range[1]) : response.status === 200 ? Number(response.headers['content-length']) : NaN;
    const acceptsRanges = response.status === 206 || /bytes/i.test(response.headers['accept-ranges'] ?? '');

    const extension =
        (contentType && CONTENT_TYPE_EXTENSIONS[contentType]) ||
        extensionFromUrl(response.url) ||
        extensionFromUrl(originalUrl) ||
        options.containerHint;

    return {
        url: response.url,
        // Credentials stay with the origin they were meant for
        headers: sameOrigin(originalUrl, response.url) ? (options.headers ?? {}) : {},
        temporary: response.redirects.length > 0,
        stableUrl: originalUrl,
        contentType,
        contentLength: Number.isFinite(length) && length > 0 ? length : undefined,
        acceptsRanges,
        containerExtension: extension,
    };
}
