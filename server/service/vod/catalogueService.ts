import { and, asc, desc, eq, exists, gte, inArray, lte, sql } from 'drizzle-orm';

import { getDatabase } from '../../db/database';
import { MediaDetails, PlaybackTarget, VodMediaType } from '../../types/vod/VodTypes';
import { normaliseTitle, packGenres, unpackGenres } from '../../utils/vodTitles';
import loggingService from '../loggingService';
import { syncEpisodeRows } from './catalogueIngest';
import { getProvider } from './providers';
import secretService from './secretService';
import sourceService from './sourceService';

const orm = async () => (await getDatabase()).orm();
const DETAILS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE_SIZE = 100;

export interface SearchParams {
    q?: string;
    sourceIds?: string[];
    sourceTypes?: string[];
    categories?: string[];
    genres?: string[];
    mediaType?: string;
    year?: number;
    tmdbId?: string;
    imdbId?: string;
    yearFrom?: number;
    yearTo?: number;
    sort?: string;
    page?: number;
    pageSize?: number;
}

export interface SourceOption {
    sourceItemId: string;
    sourceId: string;
    sourceName: string;
    sourceType: string;
    sourceEnabled: boolean;
    categoryName?: string;
    available: boolean;
    containerExtension?: string;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
const like = (column: any, pattern: string) => sql`${column} like ${pattern} escape '\\'`;

/** Locators are encrypted for M3U (they hold URLs with tokens) and plain JSON otherwise */
export async function readLocator(stored: string): Promise<Record<string, any>> {
    return stored.startsWith('v1:') ? secretService.decryptJson(stored) : JSON.parse(stored);
}

const toItem = (row: any) => ({
    id: row.id,
    mediaType: row.mediaType as VodMediaType,
    title: row.title,
    originalTitle: row.originalTitle ?? undefined,
    description: row.description ?? undefined,
    posterUrl: row.posterUrl ?? undefined,
    year: row.year ?? undefined,
    genres: unpackGenres(row.genres),
    durationSecs: row.durationSecs ?? undefined,
    rating: row.rating ?? undefined,
});

const toOption = (row: any): SourceOption => ({
    sourceItemId: row.id,
    sourceId: row.sourceId,
    sourceName: row.sourceName,
    sourceType: row.sourceType,
    sourceEnabled: Boolean(row.sourceEnabled),
    categoryName: row.categoryName ?? undefined,
    available: Boolean(row.available),
    containerExtension: row.containerExtension ?? undefined,
});

const catalogueService = {
    async search(params: SearchParams) {
        const { db, schema } = await orm();
        const { vodItems: items, vodSourceItems: si, mediaSources: ms } = schema;
        const pageSize = Math.min(Math.max(Math.trunc(params.pageSize ?? 48), 1), MAX_PAGE_SIZE);
        const page = Math.max(Math.trunc(params.page ?? 1), 1);

        // An item is listed when at least one enabled source offers it (matching the source/category filters)
        const sourceConditions = [eq(si.itemId, items.id), eq(si.available, true), eq(ms.enabled, true), eq(si.sourceId, ms.id)];
        if (params.sourceIds?.length) sourceConditions.push(inArray(si.sourceId, params.sourceIds));
        if (params.sourceTypes?.length) sourceConditions.push(inArray(ms.type, params.sourceTypes));
        if (params.categories?.length) sourceConditions.push(inArray(si.categoryName, params.categories));
        const offered = db.select({ one: sql`1` }).from(si).innerJoin(ms, eq(si.sourceId, ms.id)).where(and(...sourceConditions));

        const conditions: any[] = [exists(offered)];
        if (params.mediaType === 'movie' || params.mediaType === 'series') conditions.push(eq(items.mediaType, params.mediaType));
        if (params.year) conditions.push(eq(items.year, params.year));
        if (params.tmdbId) conditions.push(eq(items.tmdbId, params.tmdbId));
        if (params.imdbId) conditions.push(eq(items.imdbId, params.imdbId));
        if (params.yearFrom) conditions.push(gte(items.year, params.yearFrom));
        if (params.yearTo) conditions.push(lte(items.year, params.yearTo));
        for (const genre of params.genres ?? []) conditions.push(like(items.genres, `%|${escapeLike(genre)}|%`));
        const norm = normaliseTitle(params.q ?? '');
        // A query made only of punctuation matches nothing rather than everything
        if (params.q?.trim() && !norm) conditions.push(sql`1 = 0`);
        for (const token of norm.split(' ').filter(Boolean)) conditions.push(like(items.titleNorm, `%${escapeLike(token)}%`));
        const where = and(...conditions);

        const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(items).where(where);
        const sort = params.sort ?? (norm ? 'relevance' : 'title');
        const order =
            sort === 'year_desc' ? [sql`${items.year} is null`, desc(items.year), asc(items.titleNorm)]
            : sort === 'year_asc' ? [sql`${items.year} is null`, asc(items.year), asc(items.titleNorm)]
            : sort === 'rating_desc' ? [sql`${items.rating} is null`, desc(items.rating), asc(items.titleNorm)]
            : sort === 'recent' ? [desc(items.createdAt), asc(items.titleNorm)]
            : sort === 'title_desc' ? [desc(items.titleNorm)]
            : sort === 'relevance' && norm ? [sql`case when ${items.titleNorm} = ${norm} then 0 when ${items.titleNorm} like ${`${escapeLike(norm)}%`} escape '\\' then 1 else 2 end`, asc(items.titleNorm)]
            : [asc(items.titleNorm), asc(items.year)];
        const rows: any[] = await db.select().from(items).where(where).orderBy(...order).limit(pageSize).offset((page - 1) * pageSize);

        const options = await catalogueService.optionsFor(rows.map((row) => row.id));
        return {
            total: Number(n),
            page,
            pageSize,
            items: rows.map((row) => {
                const sources = options.get(row.id) ?? [];
                return { ...toItem(row), sources, preferredSourceItemId: catalogueService.preferred(sources, params)?.sourceItemId };
            }),
        };
    },

    /** The source an item would be downloaded from by default: the one the user filtered on, else the oldest source */
    preferred(options: SourceOption[], params: Pick<SearchParams, 'sourceIds'> = {}): SourceOption | undefined {
        const usable = options.filter((o) => o.available && o.sourceEnabled);
        return usable.find((o) => params.sourceIds?.includes(o.sourceId)) ?? usable[0];
    },

    async optionsFor(itemIds: string[], includeUnavailable = false): Promise<Map<string, SourceOption[]>> {
        const result = new Map<string, SourceOption[]>();
        if (itemIds.length === 0) return result;
        const { db, schema } = await orm();
        const { vodSourceItems: si, mediaSources: ms } = schema;
        const rows: any[] = await db
            .select({
                id: si.id, itemId: si.itemId, sourceId: si.sourceId, categoryName: si.categoryName, available: si.available,
                containerExtension: si.containerExtension, sourceName: ms.name, sourceType: ms.type, sourceEnabled: ms.enabled,
            })
            .from(si)
            .innerJoin(ms, eq(si.sourceId, ms.id))
            .where(and(inArray(si.itemId, itemIds), includeUnavailable ? undefined : eq(si.available, true), includeUnavailable ? undefined : eq(ms.enabled, true)))
            .orderBy(asc(ms.createdAt), asc(ms.name));
        for (const row of rows) {
            const list = result.get(row.itemId) ?? [];
            list.push(toOption(row));
            result.set(row.itemId, list);
        }
        return result;
    },

    async facets() {
        const { db, schema } = await orm();
        const { vodItems: items, vodSourceItems: si, mediaSources: ms } = schema;
        const live = and(eq(si.available, true), eq(ms.enabled, true));
        const sources: any[] = await db
            .select({ id: ms.id, name: ms.name, type: ms.type, count: sql<number>`count(*)` })
            .from(si).innerJoin(ms, eq(si.sourceId, ms.id)).where(live).groupBy(ms.id, ms.name, ms.type).orderBy(asc(ms.name));
        const categories: any[] = await db
            .select({ name: si.categoryName, count: sql<number>`count(*)` })
            .from(si).innerJoin(ms, eq(si.sourceId, ms.id)).where(and(live, sql`${si.categoryName} is not null`)).groupBy(si.categoryName).orderBy(asc(si.categoryName)).limit(1000);
        const genreRows: any[] = await db.select({ genres: items.genres }).from(items).where(sql`${items.genres} is not null`).groupBy(items.genres);
        const genres = [...new Set(genreRows.flatMap((row) => unpackGenres(row.genres)))].sort((a, b) => a.localeCompare(b));
        const [years] = await db.select({ min: sql<number>`min(${items.year})`, max: sql<number>`max(${items.year})` }).from(items);
        return {
            sources: sources.map((s) => ({ id: s.id, name: s.name, type: s.type, count: Number(s.count) })),
            categories: categories.map((c) => ({ name: c.name, count: Number(c.count) })),
            genres,
            years: { min: years?.min ?? undefined, max: years?.max ?? undefined },
        };
    },

    async getItem(id: string) {
        const { db, schema } = await orm();
        const [row] = await db.select().from(schema.vodItems).where(eq(schema.vodItems.id, id));
        if (!row) return undefined;
        const sources = (await catalogueService.optionsFor([id], true)).get(id) ?? [];
        return { ...toItem(row), sources, preferredSourceItemId: catalogueService.preferred(sources)?.sourceItemId };
    },

    async getSourceItem(sourceItemId: string) {
        const { db, schema } = await orm();
        const { vodSourceItems: si, mediaSources: ms } = schema;
        const [row] = await db.select().from(si).where(eq(si.id, sourceItemId));
        if (!row) return undefined;
        const [source] = await db.select().from(ms).where(eq(ms.id, row.sourceId));
        return { row, source };
    },

    /** Looks up the episodes of a source item, fetching them from the provider the first time (or when stale) */
    async getEpisodes(sourceItemId: string) {
        const found = await catalogueService.getSourceItem(sourceItemId);
        if (!found || found.row.mediaType !== 'series') return [];
        await catalogueService.ensureDetails(sourceItemId).catch((error) => loggingService.error(`Could not load episodes: ${error?.message ?? error}`));
        const { db, schema } = await orm();
        const rows: any[] = await db
            .select()
            .from(schema.vodEpisodes)
            .where(and(eq(schema.vodEpisodes.sourceItemId, sourceItemId), eq(schema.vodEpisodes.available, true)))
            .orderBy(asc(schema.vodEpisodes.season), asc(schema.vodEpisodes.episode));
        return rows.map((row) => ({
            id: row.id,
            season: row.season,
            episode: row.episode,
            title: row.title ?? undefined,
            description: row.description ?? undefined,
            durationSecs: row.durationSecs ?? undefined,
            imageUrl: row.imageUrl ?? undefined,
        }));
    },

    /** Pulls provider details (plot, genres, episodes...) once a day per source item, enriching the catalogue entry */
    async ensureDetails(sourceItemId: string): Promise<void> {
        const found = await catalogueService.getSourceItem(sourceItemId);
        if (!found || !found.source?.enabled) return;
        const { row } = found;
        if (row.detailsFetchedAt && Date.now() - row.detailsFetchedAt < DETAILS_TTL_MS) return;
        const source = await sourceService.load(row.sourceId);
        if (!source) return;
        const provider = getProvider(source.type);
        const locator = await readLocator(row.locator);
        const details: MediaDetails = await provider.getMediaDetails(source, {
            externalId: row.externalId,
            locator,
            mediaType: row.mediaType,
            containerExtension: row.containerExtension ?? undefined,
        });
        const { db, schema } = await orm();
        if (details.episodes) await syncEpisodeRows(sourceItemId, details.episodes, source.type === 'm3u');
        const [item] = await db.select().from(schema.vodItems).where(eq(schema.vodItems.id, row.itemId));
        if (item) {
            const patch: Record<string, any> = {};
            const fill = (field: string, value: any) => {
                if (value != null && value !== '' && (item[field] == null || item[field] === '')) patch[field] = value;
            };
            fill('description', details.description);
            fill('posterUrl', details.posterUrl);
            fill('genres', packGenres(details.genres));
            fill('durationSecs', details.durationSecs);
            fill('rating', details.rating);
            fill('year', details.year);
            fill('tmdbId', details.tmdbId);
            fill('imdbId', details.imdbId);
            fill('originalTitle', details.originalTitle);
            if (Object.keys(patch).length) await db.update(schema.vodItems).set({ ...patch, updatedAt: Date.now() }).where(eq(schema.vodItems.id, item.id));
        }
        await db.update(schema.vodSourceItems).set({ detailsFetchedAt: Date.now() }).where(eq(schema.vodSourceItems.id, sourceItemId));
    },

    /** Everything needed to fetch or point at one playable thing: a film, or one episode of a series */
    async getPlayTarget(sourceItemId: string, episodeId?: string) {
        const found = await catalogueService.getSourceItem(sourceItemId);
        if (!found) return undefined;
        const { row, source: sourceRow } = found;
        const source = await sourceService.load(row.sourceId);
        if (!source || !sourceRow) return undefined;
        const { db, schema } = await orm();
        let episode: any;
        let target: PlaybackTarget;
        if (row.mediaType === 'series') {
            if (!episodeId) throw new Error('Choose an episode of this series');
            [episode] = await db.select().from(schema.vodEpisodes).where(and(eq(schema.vodEpisodes.id, episodeId), eq(schema.vodEpisodes.sourceItemId, sourceItemId)));
            if (!episode) throw new Error('That episode is not available from this source');
            target = { locator: await readLocator(episode.locator), containerExtension: episode.containerExtension ?? undefined, mediaType: 'series' };
        } else {
            target = { locator: await readLocator(row.locator), containerExtension: row.containerExtension ?? undefined, mediaType: 'movie' };
        }
        const [item] = await db.select().from(schema.vodItems).where(eq(schema.vodItems.id, row.itemId));
        return { source, sourceRow, row, item, episode, target, available: Boolean(row.available) && (episode ? Boolean(episode.available) : true) };
    },

    /** What one source provides, for the source's own page */
    async listSourceContent(sourceId: string, params: { q?: string; categoryId?: string; mediaType?: string; page?: number; pageSize?: number }) {
        const { db, schema } = await orm();
        const si = schema.vodSourceItems;
        const pageSize = Math.min(Math.max(Math.trunc(params.pageSize ?? 50), 1), MAX_PAGE_SIZE);
        const page = Math.max(Math.trunc(params.page ?? 1), 1);
        const conditions: any[] = [eq(si.sourceId, sourceId)];
        if (params.categoryId) conditions.push(eq(si.categoryExternalId, params.categoryId));
        if (params.mediaType === 'movie' || params.mediaType === 'series') conditions.push(eq(si.mediaType, params.mediaType));
        for (const token of (params.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)) conditions.push(like(sql`lower(${si.title})`, `%${escapeLike(token)}%`));
        const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(si).where(and(...conditions));
        const rows: any[] = await db
            .select({ id: si.id, itemId: si.itemId, title: si.title, mediaType: si.mediaType, categoryName: si.categoryName, available: si.available, unavailableSince: si.unavailableSince })
            .from(si).where(and(...conditions)).orderBy(asc(si.title)).limit(pageSize).offset((page - 1) * pageSize);
        const categories: any[] = await db.select().from(schema.mediaSourceCategories).where(eq(schema.mediaSourceCategories.sourceId, sourceId)).orderBy(asc(schema.mediaSourceCategories.name));
        return {
            total: Number(n), page, pageSize,
            items: rows.map((row) => ({ ...row, unavailableSince: row.unavailableSince ?? undefined })),
            categories: categories.map((c) => ({ id: c.externalId, name: c.name, mediaType: c.mediaType, itemCount: c.itemCount })),
        };
    },

    async listSyncRuns(sourceId: string, limit = 10) {
        const { db, schema } = await orm();
        const rows: any[] = await db.select().from(schema.vodSyncRuns).where(eq(schema.vodSyncRuns.sourceId, sourceId)).orderBy(desc(schema.vodSyncRuns.startedAt)).limit(limit);
        return rows.map((row) => ({ ...row, warnings: row.warnings ? JSON.parse(row.warnings) : [] }));
    },
};

export default catalogueService;
