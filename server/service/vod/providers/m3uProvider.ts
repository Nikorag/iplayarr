import {
    LoadedSource,
    MediaDetails,
    PlaybackTarget,
    ProviderCategory,
    ProviderEpisode,
    ProviderMedia,
    ResolvedPlayback,
    SyncContext,
    SyncStats,
    TestConnectionResult,
    VodProvider,
} from '../../../types/vod/VodTypes';
import { HttpStatusError, redactUrl, safeRequest, scrubMessage, withRetry } from '../../../utils/safeHttp';
import { M3uEntry, parseM3u } from '../../../utils/streamParsers';
import { clampRating, parseEpisodeTitle, safeImageUrl, sha1, toYear } from '../../../utils/vodTitles';
import { classifyM3uEntry } from '../m3uClassifier';
import { resolveHttpPlayback } from '../playbackResolver';
import { policyFor, USER_AGENT } from './policy';

const SENSITIVE_QUERY = /^(token|access_token|auth|key|apikey|api_key|password|pass|pwd|secret|sig|signature|bearer|expires|exp|e|t)$/i;

/** Tokens in a stream URL change when the playlist is regenerated, so they must not be part of an item's identity */
export function stableEntryKey(url: string): string {
    try {
        const parsed = new URL(url);
        const params = [...parsed.searchParams.entries()].filter(([key]) => !SENSITIVE_QUERY.test(key)).sort(([a], [b]) => a.localeCompare(b));
        return `${parsed.host}${decodeURIComponent(parsed.pathname)}?${params.map(([k, v]) => `${k}=${v}`).join('&')}`;
    } catch {
        return url;
    }
}

const isHttp = (url: string) => /^https?:\/\//i.test(url);

const extensionOf = (url: string): string | undefined => {
    try {
        return /\.([A-Za-z0-9]{2,4})$/.exec(new URL(url).pathname)?.[1].toLowerCase();
    } catch {
        return undefined;
    }
};

/** Basic credentials only travel to the playlist's own origin */
function authHeaders(source: LoadedSource, targetUrl: string): Record<string, string> {
    const { username, password, url } = source.secret;
    if (!username && !password) return {};
    try {
        if (new URL(targetUrl).origin !== new URL(url).origin || new URL(targetUrl).username) return {};
    } catch {
        return {};
    }
    return { Authorization: `Basic ${Buffer.from(`${username ?? ''}:${password ?? ''}`).toString('base64')}` };
}

const secretsOf = (source: LoadedSource) => [source.secret.password, source.secret.username];

interface SeriesAccumulator {
    media: ProviderMedia;
    episodes: ProviderEpisode[];
}

async function openPlaylist(source: LoadedSource) {
    const policy = await policyFor(source);
    return withRetry(async () => {
        const response = await safeRequest(source.secret.url, {
            policy,
            headers: { ...authHeaders(source, source.secret.url), 'User-Agent': USER_AGENT },
            timeoutMs: 60000,
        });
        if (response.status === 401 || response.status === 403) {
            response.stream.destroy();
            throw new HttpStatusError('The playlist server rejected the credentials', response.status);
        }
        if (response.status < 200 || response.status >= 300) {
            response.stream.destroy();
            throw new HttpStatusError(`The playlist server answered HTTP ${response.status}`, response.status);
        }
        return response;
    });
}

const m3uProvider: VodProvider = {
    type: 'm3u',

    async testConnection(source): Promise<TestConnectionResult> {
        try {
            const response = await openPlaylist(source);
            let entries = 0;
            let sawHeader = false;
            let preview = '';
            // Look at the first few entries only: enough to tell it is a playlist
            for await (const chunk of response.stream) {
                preview += chunk.toString('utf-8');
                if (preview.length > 64 * 1024) break;
            }
            response.stream.destroy();
            sawHeader = /^\uFEFF?\s*#EXTM3U/i.test(preview);
            entries = (preview.match(/#EXTINF:/gi) ?? []).length;
            if (!sawHeader && entries === 0 && !/^\s*https?:\/\//im.test(preview)) {
                return { ok: false, message: 'The URL did not return an M3U playlist' };
            }
            return { ok: true, message: 'Playlist reachable', info: { extendedM3u: sawHeader } };
        } catch (error: any) {
            return { ok: false, message: scrubMessage(error?.message ?? 'Connection failed', secretsOf(source)) };
        }
    },

    async synchronise(source: LoadedSource, context: SyncContext): Promise<SyncStats> {
        const stats: SyncStats = { seen: 0, skipped: 0, warnings: [], truncated: false };
        const includeAmbiguous = source.config.includeAmbiguous === true;
        const response = await openPlaylist(source);
        const categories = new Set<string>();
        const series = new Map<string, SeriesAccumulator>();
        const skipped: Record<string, number> = {};
        const skip = (reason: string) => {
            stats.skipped++;
            skipped[reason] = (skipped[reason] ?? 0) + 1;
        };
        const emitted = new Set<string>();

        for await (const entry of parseM3u(response.stream)) {
            if (context.signal?.aborted) {
                response.stream.destroy();
                throw new Error('Synchronisation was cancelled');
            }
            if (!isHttp(entry.url)) {
                skip('unsupported protocol');
                continue;
            }
            const classification = classifyM3uEntry(entry);
            if (classification.kind === 'live') {
                skip('live TV');
                continue;
            }
            if (classification.kind === 'ambiguous' && !includeAmbiguous) {
                skip('unclear whether live or VOD');
                continue;
            }
            if (stats.seen >= context.maxItems) {
                stats.truncated = true;
                response.stream.destroy();
                break;
            }
            const toMetadata = (entryToStore: M3uEntry) => ({
                classification,
                group: entryToStore.group,
                tvgId: entryToStore.tvgId,
                tvgName: entryToStore.tvgName,
                playlistDuration: entryToStore.duration,
            });
            const groupName = entry.group?.trim();
            const episode = classification.kind === 'episode' || classification.kind === 'ambiguous' ? parseEpisodeTitle(entry.title) : undefined;
            const mediaType = episode ? 'series' : 'movie';
            if (groupName && !categories.has(`${mediaType}:${groupName}`)) {
                categories.add(`${mediaType}:${groupName}`);
                context.sink.category({ externalId: groupName, name: groupName, mediaType });
            }
            const base = {
                categoryExternalId: groupName,
                categoryName: groupName,
                posterUrl: safeImageUrl(entry.tvgLogo),
                containerExtension: extensionOf(entry.url),
            };
            stats.seen++;

            if (episode) {
                const seriesKey = `${groupName ?? ''}|${episode.show.toLowerCase()}`;
                let accumulator = series.get(seriesKey);
                if (!accumulator) {
                    accumulator = {
                        media: {
                            ...base,
                            externalId: `s:${sha1(seriesKey).slice(0, 24)}`,
                            mediaType: 'series',
                            title: episode.show,
                            year: toYear(entry.title),
                            locator: { series: true },
                            metadata: { group: groupName, tvgId: entry.tvgId },
                        },
                        episodes: [],
                    };
                    series.set(seriesKey, accumulator);
                }
                let externalId = `e:${sha1(stableEntryKey(entry.url)).slice(0, 24)}`;
                while (emitted.has(externalId)) externalId += 'x';
                emitted.add(externalId);
                accumulator.episodes.push({
                    externalId,
                    season: episode.season,
                    episode: episode.episode,
                    title: episode.episodeTitle,
                    durationSecs: entry.duration && entry.duration > 0 ? entry.duration : undefined,
                    imageUrl: safeImageUrl(entry.tvgLogo),
                    containerExtension: base.containerExtension,
                    locator: { url: entry.url },
                });
                if (!accumulator.media.posterUrl) accumulator.media.posterUrl = base.posterUrl;
                continue;
            }

            let externalId = `m:${sha1(`${entry.tvgId ?? ''}|${stableEntryKey(entry.url)}`).slice(0, 24)}`;
            while (emitted.has(externalId)) externalId += 'x';
            emitted.add(externalId);
            await context.sink.media({
                ...base,
                externalId,
                mediaType: 'movie',
                title: entry.title,
                year: toYear(entry.title),
                durationSecs: entry.duration && entry.duration > 0 ? entry.duration : undefined,
                rating: clampRating(entry.attributes['tvg-rating']),
                locator: { url: entry.url },
                metadata: toMetadata(entry),
            });
        }

        for (const { media, episodes } of series.values()) {
            await context.sink.media({ ...media, episodes });
        }

        const reasons = Object.entries(skipped).map(([reason, count]) => `${count} ${reason}`);
        if (reasons.length) stats.warnings.push(`Skipped ${reasons.join(', ')}`);
        if (stats.truncated) stats.warnings.push(`Stopped after ${context.maxItems} items (the per-source limit)`);
        return stats;
    },

    async getCategories(source): Promise<ProviderCategory[]> {
        const result = new Map<string, ProviderCategory>();
        for await (const media of m3uProvider.getMedia(source)) {
            if (media.categoryName) {
                result.set(`${media.mediaType}:${media.categoryName}`, { externalId: media.categoryName, name: media.categoryName, mediaType: media.mediaType });
            }
        }
        return [...result.values()];
    },

    async *getMedia(source, options = {}): AsyncIterable<ProviderMedia> {
        const collected: ProviderMedia[] = [];
        const limit = options.limit ?? Infinity;
        await m3uProvider.synchronise(source, {
            maxItems: Math.min(limit, 100000),
            sink: {
                category: () => undefined,
                media: async (media) => {
                    if (!options.categoryId || media.categoryExternalId === options.categoryId) collected.push(media);
                },
            },
        });
        yield* collected.slice(0, limit);
    },

    async getMediaDetails(_source, target): Promise<MediaDetails> {
        // A playlist has nothing beyond what the entry itself said
        return { metadata: { externalId: target.externalId } };
    },

    buildPlaybackUrl(_source, target: PlaybackTarget): string {
        const url = target.locator?.url;
        if (typeof url !== 'string' || !isHttp(url)) {
            throw new Error('This item has no playable URL');
        }
        return url;
    },

    async resolvePlaybackUrl(source, target): Promise<ResolvedPlayback> {
        const url = m3uProvider.buildPlaybackUrl(source, target);
        try {
            return await resolveHttpPlayback(url, {
                policy: await policyFor(source),
                headers: { ...authHeaders(source, url), 'User-Agent': USER_AGENT },
                containerHint: target.containerExtension,
            });
        } catch (error: any) {
            throw new Error(scrubMessage(error?.message ?? 'Could not resolve the media URL', [...secretsOf(source), url]));
        }
    },
};

export { redactUrl };
export default m3uProvider;
