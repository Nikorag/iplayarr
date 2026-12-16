import { createError, defineEventHandler, getHeader, getQuery, getRouterParam, sendStream, setHeader, setResponseStatus } from 'h3';

import loggingService from '../../../service/loggingService';
import catalogueService from '../../../service/vod/catalogueService';
import { getProvider } from '../../../service/vod/providers';
import { policyFor } from '../../../service/vod/providers/policy';
import secretService from '../../../service/vod/secretService';
import { ResolvedPlayback } from '../../../types/vod/VodTypes';
import { safeRequest, scrubMessage, UnsafeUrlError } from '../../../utils/safeHttp';

// Resolved URLs are reused briefly: a player seeking around makes many requests in a few seconds
const RESOLVE_TTL_MS = 30_000;
const resolved = new Map<string, { at: number; value: ResolvedPlayback }>();

/**
 * iPlayarr's own playback URL for a VOD item (what a STRM file holds in "managed" mode). It finds the provider's
 * *current* URL each time, so expiring tokens and temporary redirect URLs never go stale inside a STRM file, and it
 * streams the answer straight through (Range requests included) without ever holding the file in memory. The link is
 * authorised by a signature that covers only this item: it carries neither the API key nor any provider credential.
 */
export default defineEventHandler(async (event) => {
    const sourceItemId = getRouterParam(event, 'id') as string;
    const { e, t } = getQuery(event) as { e?: string; t?: string };
    if (!t || !(await secretService.verify(`${sourceItemId}:${e ?? ''}`, t))) {
        throw createError({ statusCode: 401, statusMessage: 'Not authorised' });
    }
    const target = await catalogueService.getPlayTarget(sourceItemId, e || undefined).catch(() => undefined);
    if (!target || !target.source.enabled || !target.available) {
        throw createError({ statusCode: 404, statusMessage: 'This item is not available' });
    }

    const cacheKey = `${sourceItemId}:${e ?? ''}`;
    let playback = resolved.get(cacheKey);
    if (!playback || Date.now() - playback.at > RESOLVE_TTL_MS) {
        try {
            playback = { at: Date.now(), value: await getProvider(target.source.type).resolvePlaybackUrl(target.source, target.target) };
        } catch (error: any) {
            loggingService.error(`VOD playback of '${target.row.title}' failed: ${error?.message}`);
            throw createError({ statusCode: 502, statusMessage: 'The provider could not be reached' });
        }
        resolved.set(cacheKey, playback);
        if (resolved.size > 200) resolved.delete(resolved.keys().next().value as string);
    }
    const { value } = playback;

    setHeader(event, 'Accept-Ranges', 'bytes');
    setHeader(event, 'Cache-Control', 'no-store');
    if (event.method === 'HEAD') {
        if (value.contentType) setHeader(event, 'Content-Type', value.contentType);
        if (value.contentLength) setHeader(event, 'Content-Length', value.contentLength);
        return '';
    }

    const headers: Record<string, string> = { ...value.headers };
    for (const name of ['range', 'if-range']) {
        const forwarded = getHeader(event, name);
        if (forwarded && forwarded.length < 200) headers[name] = forwarded;
    }
    try {
        const controller = new AbortController();
        event.node.res.on('close', () => controller.abort());
        const upstream = await safeRequest(value.url, { policy: await policyFor(target.source), headers, timeoutMs: 30000, signal: controller.signal });
        if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404 || upstream.status === 410) {
            upstream.stream.destroy();
            resolved.delete(cacheKey);
            throw createError({ statusCode: upstream.status === 404 || upstream.status === 410 ? 404 : 502, statusMessage: 'The provider no longer serves this item' });
        }
        setResponseStatus(event, upstream.status);
        for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
            if (upstream.headers[name]) setHeader(event, name, upstream.headers[name]);
        }
        event.node.res.on('close', () => upstream.stream.destroy());
        return sendStream(event, upstream.stream);
    } catch (error: any) {
        if (error?.statusCode) throw error;
        resolved.delete(cacheKey);
        loggingService.error(`VOD playback proxy failed: ${scrubMessage(error?.message)}`);
        throw createError({ statusCode: error instanceof UnsafeUrlError ? 403 : 502, statusMessage: 'The provider could not be reached' });
    }
});
