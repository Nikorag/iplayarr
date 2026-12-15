import pLimit from 'p-limit';

import {
    LoadedSource,
    MediaDetails,
    PlaybackTarget,
    ProviderCategory,
    ProviderEpisode,
    ProviderMedia,
    ResolvedPlayback,
    SyncStats,
    TestConnectionResult,
    VodMediaType,
    VodProvider,
} from '../../../types/vod/VodTypes';
import { HttpStatusError, readText, safeRequest, scrubMessage, UrlPolicy, withRetry } from '../../../utils/safeHttp';
import { streamJsonArray } from '../../../utils/streamParsers';
import {
    clampRating,
    cleanTitle,
    parseDuration,
    safeImageUrl,
    splitGenres,
    toNumber,
    toYear,
} from '../../../utils/vodTitles';
import { resolveHttpPlayback } from '../playbackResolver';
import { policyFor, USER_AGENT } from './policy';

const API_TIMEOUT_MS = 60000;
const MAX_INFO_BYTES = 8 * 1024 * 1024;

/** "http://host:8080/c/" or ".../player_api.php?..." both mean "http://host:8080" */
export function normaliseServerUrl(raw: string): string {
    const url = new URL(raw.trim());
    url.search = '';
    url.hash = '';
    url.username = '';
    url.password = '';
    url.pathname = url.pathname.replace(/\/(?:player_api|get|xmltv|panel_api)\.php$/i, '').replace(/\/c\/?$/i, '').replace(/\/+$/, '');
    return url.toString().replace(/\/+$/, '');
}

const secretsOf = (source: LoadedSource) => [source.secret.password, source.secret.username];
const str = (value: unknown): string | undefined => (value == null || value === '' ? undefined : String(value));
const asArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : value && typeof value === 'object' ? (Object.values(value) as T[]) : []);

class XtreamApi {
    constructor(
        private source: LoadedSource,
        private policy: UrlPolicy
    ) {}

    private url(action?: string, params: Record<string, string | number> = {}): string {
        const base = normaliseServerUrl(this.source.secret.url);
        const query = new URLSearchParams({
            username: this.source.secret.username ?? '',
            password: this.source.secret.password ?? '',
            ...(action ? { action } : {}),
            ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
        });
        return `${base}/player_api.php?${query.toString()}`;
    }

    private async open(action?: string, params?: Record<string, string | number>) {
        return withRetry(async () => {
            const response = await safeRequest(this.url(action, params), {
                policy: this.policy,
                headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
                timeoutMs: API_TIMEOUT_MS,
            });
            if (response.status === 401 || response.status === 403) {
                response.stream.destroy();
                throw new HttpStatusError('The server rejected the username or password', response.status);
            }
            if (response.status < 200 || response.status >= 300) {
                response.stream.destroy();
                throw new HttpStatusError(`The server answered HTTP ${response.status}`, response.status);
            }
            return response;
        }).catch((error) => {
            throw new Error(scrubMessage(error?.message ?? 'Request failed', secretsOf(this.source)));
        });
    }

    /** A small JSON document (account info, details) */
    async json(action?: string, params?: Record<string, string | number>): Promise<any> {
        const response = await this.open(action, params);
        const text = await readText(response.stream, MAX_INFO_BYTES);
        const trimmed = text.trim();
        if (trimmed.startsWith('<')) {
            throw new Error('The server returned a web page: this does not look like a Xtream Codes API');
        }
        try {
            return JSON.parse(trimmed);
        } catch {
            throw new Error('The server answered with something that is not JSON');
        }
    }

    /** A potentially huge list, streamed element by element */
    async *list(action: string, params?: Record<string, string | number>): AsyncGenerator<any> {
        const response = await this.open(action, params);
        const type = response.headers['content-type'] ?? '';
        if (/text\/html/i.test(type)) {
            response.stream.destroy();
            throw new Error('The server returned a web page: this does not look like a Xtream Codes API');
        }
        yield* streamJsonArray(response.stream);
    }
}

const toCategory = (raw: any, mediaType: VodMediaType): ProviderCategory | undefined => {
    const id = str(raw?.category_id);
    const name = str(raw?.category_name);
    return id && name ? { externalId: id, name, mediaType } : undefined;
};

function toMovie(raw: any, categories: Map<string, string>): ProviderMedia | undefined {
    const id = str(raw?.stream_id);
    const name = str(raw?.name ?? raw?.title);
    if (!id || !name) return undefined;
    const cleaned = cleanTitle(name);
    const category = str(raw.category_id);
    return {
        externalId: id,
        mediaType: 'movie',
        title: cleaned.title,
        year: toYear(raw.year) ?? toYear(raw.releasedate) ?? cleaned.year,
        posterUrl: safeImageUrl(raw.stream_icon ?? raw.cover),
        rating: clampRating(raw.rating) ?? clampRating((toNumber(raw.rating_5based) ?? 0) * 2),
        categoryExternalId: category,
        categoryName: category ? categories.get(category) : undefined,
        containerExtension: str(raw.container_extension)?.replace(/^\./, '').toLowerCase() || 'mp4',
        tmdbId: str(raw.tmdb ?? raw.tmdb_id),
        durationSecs: parseDuration(raw.duration_secs),
        locator: { streamId: id },
        metadata: { added: str(raw.added), providerName: name },
    };
}

function toSeries(raw: any, categories: Map<string, string>): ProviderMedia | undefined {
    const id = str(raw?.series_id);
    const name = str(raw?.name ?? raw?.title);
    if (!id || !name) return undefined;
    const cleaned = cleanTitle(name);
    const category = str(raw.category_id);
    return {
        externalId: id,
        mediaType: 'series',
        title: cleaned.title,
        year: toYear(raw.releaseDate ?? raw.release_date ?? raw.year) ?? cleaned.year,
        description: str(raw.plot),
        posterUrl: safeImageUrl(raw.cover),
        genres: splitGenres(raw.genre),
        rating: clampRating(raw.rating) ?? clampRating((toNumber(raw.rating_5based) ?? 0) * 2),
        categoryExternalId: category,
        categoryName: category ? categories.get(category) : undefined,
        tmdbId: str(raw.tmdb ?? raw.tmdb_id),
        locator: { seriesId: id },
        metadata: { lastModified: str(raw.last_modified), providerName: name },
    };
}

function toEpisodes(info: any): ProviderEpisode[] {
    const result: ProviderEpisode[] = [];
    const episodes = info?.episodes;
    const groups: [string | undefined, any[]][] = Array.isArray(episodes)
        ? [[undefined, episodes.flat()]]
        : Object.entries(episodes ?? {}).map(([season, list]) => [season, asArray<any>(list)]);
    for (const [season, list] of groups) {
        for (const raw of list) {
            const id = str(raw?.id);
            if (!id) continue;
            result.push({
                externalId: id,
                season: toNumber(raw.season) ?? toNumber(season) ?? 1,
                episode: toNumber(raw.episode_num) ?? result.length + 1,
                title: str(raw.title),
                description: str(raw.info?.plot),
                durationSecs: toNumber(raw.info?.duration_secs) ?? parseDuration(raw.info?.duration),
                imageUrl: safeImageUrl(raw.info?.movie_image),
                containerExtension: str(raw.container_extension)?.replace(/^\./, '').toLowerCase() || 'mp4',
                locator: { episodeId: id },
            });
        }
    }
    return result.sort((a, b) => a.season - b.season || a.episode - b.episode);
}

const xtreamProvider: VodProvider = {
    type: 'xtream',

    async testConnection(source): Promise<TestConnectionResult> {
        try {
            normaliseServerUrl(source.secret.url);
            const api = new XtreamApi(source, await policyFor(source));
            const data = await api.json();
            const user = data?.user_info;
            if (!user || user.auth === 0 || user.auth === '0') {
                return { ok: false, message: 'The server rejected the username or password' };
            }
            const status = str(user.status);
            if (status && !/active/i.test(status)) {
                return { ok: false, message: `The account is ${status.toLowerCase()}` };
            }
            const expiry = toNumber(user.exp_date);
            return {
                ok: true,
                message: 'Connected',
                info: {
                    status,
                    expires: expiry ? new Date(expiry * 1000).toISOString().slice(0, 10) : undefined,
                    maxConnections: toNumber(user.max_connections),
                    activeConnections: toNumber(user.active_cons),
                    trial: str(user.is_trial) === '1' ? true : undefined,
                },
            };
        } catch (error: any) {
            return { ok: false, message: scrubMessage(error?.message ?? 'Connection failed', secretsOf(source)) };
        }
    },

    async synchronise(source, context): Promise<SyncStats> {
        const stats: SyncStats = { seen: 0, skipped: 0, warnings: [], truncated: false };
        const api = new XtreamApi(source, await policyFor(source));
        const kinds: { type: VodMediaType; categories: string; list: string; map: (raw: any, c: Map<string, string>) => ProviderMedia | undefined }[] = [
            { type: 'movie', categories: 'get_vod_categories', list: 'get_vod_streams', map: toMovie },
        ];
        if (source.config.includeSeries !== false) {
            kinds.push({ type: 'series', categories: 'get_series_categories', list: 'get_series', map: toSeries });
        }
        let anySucceeded = false;
        let lastError: Error | undefined;

        for (const kind of kinds) {
            const categories = new Map<string, string>();
            try {
                for await (const raw of api.list(kind.categories)) {
                    const category = toCategory(raw, kind.type);
                    if (category) {
                        categories.set(category.externalId, category.name);
                        context.sink.category(category);
                    }
                }
            } catch (error: any) {
                // Categories are decoration: carry on without them
                stats.warnings.push(`Could not read ${kind.type} categories: ${error.message}`);
            }

            const consume = async (rows: AsyncGenerator<any>) => {
                for await (const raw of rows) {
                    if (context.signal?.aborted) throw new Error('Synchronisation was cancelled');
                    if (stats.seen >= context.maxItems) {
                        stats.truncated = true;
                        break;
                    }
                    const media = kind.map(raw, categories);
                    if (!media) {
                        stats.skipped++;
                        continue;
                    }
                    stats.seen++;
                    await context.sink.media(media);
                }
            };

            try {
                await consume(api.list(kind.list));
                anySucceeded = true;
            } catch (error: any) {
                // Some servers cannot produce the whole list in one go: ask category by category instead
                if (categories.size === 0 || context.signal?.aborted) {
                    lastError = error;
                    stats.partial = true;
                    stats.warnings.push(`Could not read ${kind.type} list: ${error.message}`);
                    continue;
                }
                const limit = pLimit(2);
                let failures = 0;
                const ids = [...categories.keys()];
                await Promise.all(
                    ids.map((id) =>
                        limit(async () => {
                            try {
                                await consume(api.list(kind.list, { category_id: id }));
                            } catch {
                                failures++;
                            }
                        })
                    )
                );
                if (failures < ids.length) anySucceeded = true;
                else lastError = error;
                if (failures) {
                    stats.partial = true;
                    stats.warnings.push(`${failures} of ${ids.length} ${kind.type} categories could not be read`);
                }
            }
            if (stats.truncated) break;
        }

        if (!anySucceeded) throw lastError ?? new Error('The server returned no catalogue');
        if (stats.truncated) stats.warnings.push(`Stopped after ${context.maxItems} items (the per-source limit)`);
        return stats;
    },

    async getCategories(source): Promise<ProviderCategory[]> {
        const api = new XtreamApi(source, await policyFor(source));
        const result: ProviderCategory[] = [];
        for (const [action, type] of [['get_vod_categories', 'movie'], ['get_series_categories', 'series']] as const) {
            if (type === 'series' && source.config.includeSeries === false) continue;
            for await (const raw of api.list(action)) {
                const category = toCategory(raw, type);
                if (category) result.push(category);
            }
        }
        return result;
    },

    async *getMedia(source, options = {}): AsyncIterable<ProviderMedia> {
        const api = new XtreamApi(source, await policyFor(source));
        const categories = new Map<string, string>();
        for (const category of await xtreamProvider.getCategories(source)) categories.set(category.externalId, category.name);
        let count = 0;
        const params = options.categoryId ? { category_id: options.categoryId } : undefined;
        for await (const raw of api.list('get_vod_streams', params)) {
            const media = toMovie(raw, categories);
            if (!media) continue;
            yield media;
            if (++count >= (options.limit ?? Infinity)) return;
        }
    },

    async getMediaDetails(source, target): Promise<MediaDetails> {
        const api = new XtreamApi(source, await policyFor(source));
        if (target.mediaType === 'series') {
            const data = await api.json('get_series_info', { series_id: target.externalId });
            const info = data?.info ?? {};
            return {
                description: str(info.plot),
                posterUrl: safeImageUrl(info.cover),
                genres: splitGenres(info.genre),
                year: toYear(info.releaseDate ?? info.release_date),
                rating: clampRating(info.rating) ?? clampRating((toNumber(info.rating_5based) ?? 0) * 2),
                tmdbId: str(info.tmdb ?? info.tmdb_id),
                episodes: toEpisodes(data),
                metadata: { cast: str(info.cast), director: str(info.director) },
            };
        }
        const data = await api.json('get_vod_info', { vod_id: target.externalId });
        const info = data?.info ?? {};
        return {
            description: str(info.plot ?? info.description),
            posterUrl: safeImageUrl(info.movie_image ?? info.cover_big ?? info.cover),
            genres: splitGenres(info.genre),
            durationSecs: toNumber(info.duration_secs) ?? parseDuration(info.duration),
            year: toYear(info.releasedate ?? info.release_date ?? info.year),
            rating: clampRating(info.rating) ?? clampRating((toNumber(info.rating_5based) ?? 0) * 2),
            tmdbId: str(info.tmdb_id ?? info.tmdb),
            imdbId: str(info.imdb_id),
            originalTitle: str(info.o_name),
            metadata: { cast: str(info.cast ?? info.actors), director: str(info.director), country: str(info.country) },
        };
    },

    buildPlaybackUrl(source, target: PlaybackTarget): string {
        const base = normaliseServerUrl(source.secret.url);
        const user = encodeURIComponent(source.secret.username ?? '');
        const pass = encodeURIComponent(source.secret.password ?? '');
        const ext = (target.containerExtension || 'mp4').replace(/[^A-Za-z0-9]/g, '') || 'mp4';
        const { streamId, episodeId } = target.locator ?? {};
        if (episodeId) return `${base}/series/${user}/${pass}/${encodeURIComponent(String(episodeId))}.${ext}`;
        if (streamId) return `${base}/movie/${user}/${pass}/${encodeURIComponent(String(streamId))}.${ext}`;
        throw new Error('This item has no playable stream');
    },

    async resolvePlaybackUrl(source, target): Promise<ResolvedPlayback> {
        const url = xtreamProvider.buildPlaybackUrl(source, target);
        try {
            return await resolveHttpPlayback(url, {
                policy: await policyFor(source),
                headers: { 'User-Agent': USER_AGENT },
                containerHint: target.containerExtension,
            });
        } catch (error: any) {
            throw new Error(scrubMessage(error?.message ?? 'Could not resolve the media URL', [...secretsOf(source), url]));
        }
    },
};

export default xtreamProvider;
