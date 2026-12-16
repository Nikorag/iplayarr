import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { v4 } from 'uuid';

import { getDatabase } from '../../db/database';
import { ProviderCategory, ProviderEpisode, ProviderMedia, SyncSink } from '../../types/vod/VodTypes';
import { cleanTitle, detectQuality, matchKey, packGenres, sha1 } from '../../utils/vodTitles';
import secretService from './secretService';

const BATCH_SIZE = 500;
const INSERT_CHUNK = 100;
/** Items that have not been offered by their source for this long are forgotten */
export const PURGE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

const orm = async () => (await getDatabase()).orm();

// Writes from different sources' syncs are serialised: two sources syncing together would otherwise each
// create their own catalogue entry for a film that both offer.
let writeChain: Promise<unknown> = Promise.resolve();
export const withWriteLock = <T>(work: () => Promise<T>): Promise<T> => {
    const result = writeChain.then(work);
    writeChain = result.catch(() => undefined);
    return result;
};

const chunk = <T>(items: T[], size: number): T[][] => {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
};

const key = (mediaType: string, externalId: string) => `${mediaType}|${externalId}`;

export interface IngestCounts {
    added: number;
    updated: number;
    unchanged: number;
    removed: number;
}

interface Prepared {
    media: ProviderMedia;
    title: string;
    norm: string;
    year?: number;
    hash: string;
    locator: string;
}

export class SourceIngest implements SyncSink {
    readonly counts: IngestCounts = { added: 0, updated: 0, unchanged: 0, removed: 0 };
    private buffer: ProviderMedia[] = [];
    private categories = new Map<string, ProviderCategory>();
    private writes: Promise<void> = Promise.resolve();

    constructor(
        private readonly sourceId: string,
        private readonly runId: string,
        private readonly encryptLocators: boolean
    ) {}

    category(category: ProviderCategory): void {
        this.categories.set(`${category.mediaType}|${category.externalId}`, category);
    }

    async media(media: ProviderMedia): Promise<void> {
        this.buffer.push(media);
        if (this.buffer.length >= BATCH_SIZE) await this.flush();
    }

    async flush(): Promise<void> {
        const batch = this.buffer.splice(0);
        if (batch.length === 0) return this.writes;
        // Writes are chained so a slow batch applies backpressure to the provider's parser
        this.writes = this.writes.then(() => withWriteLock(() => this.write(batch)));
        return this.writes;
    }

    private async prepare(media: ProviderMedia): Promise<Prepared> {
        const cleaned = cleanTitle(media.title);
        const year = media.year ?? cleaned.year;
        const quality = detectQuality(media.title, media.categoryName);
        if (quality) media = { ...media, metadata: { ...(media.metadata ?? {}), quality } };
        const locatorJson = JSON.stringify(media.locator ?? {});
        const hash = sha1(
            JSON.stringify([
                cleaned.title, year, media.description, media.posterUrl, media.genres, media.durationSecs, media.rating,
                media.categoryExternalId, media.categoryName, media.containerExtension, media.tmdbId, media.imdbId,
                locatorJson, media.metadata, media.episodes?.map((e) => [e.externalId, e.season, e.episode, e.title, JSON.stringify(e.locator)]),
            ])
        );
        return {
            media,
            title: cleaned.title,
            norm: cleaned.norm,
            year,
            hash,
            locator: this.encryptLocators ? await secretService.encrypt(locatorJson) : locatorJson,
        };
    }

    private async write(rawBatch: ProviderMedia[]): Promise<void> {
        const { db, schema } = await orm();
        const { vodItems: items, vodSourceItems: sourceItems } = schema;
        const now = Date.now();

        // A provider listing the same id twice is only counted once
        const unique = new Map<string, ProviderMedia>();
        for (const media of rawBatch) unique.set(key(media.mediaType, media.externalId), media);
        const prepared = await Promise.all([...unique.values()].map((media) => this.prepare(media)));

        const existingRows: any[] = [];
        for (const ids of chunk(prepared.map((p) => p.media.externalId), 400)) {
            existingRows.push(...(await db.select().from(sourceItems).where(and(eq(sourceItems.sourceId, this.sourceId), inArray(sourceItems.externalId, ids)))));
        }
        const existing = new Map<string, any>(existingRows.map((row) => [key(row.mediaType, row.externalId), row]));

        const unchangedIds: string[] = [];
        const changed: { row: any; prepared: Prepared }[] = [];
        const fresh: Prepared[] = [];
        for (const p of prepared) {
            const row = existing.get(key(p.media.mediaType, p.media.externalId));
            if (!row) fresh.push(p);
            else if (row.contentHash === p.hash) unchangedIds.push(row.id);
            else changed.push({ row, prepared: p });
        }

        // Records that need a catalogue entry: new ones, and changed ones that now look like a different title
        const needMatch = [...fresh, ...changed.map((c) => c.prepared)];
        const candidates = await this.loadCandidates(needMatch);
        const newItems: any[] = [];
        const itemUpdates = new Map<string, Record<string, any>>();

        const matchOrCreate = (p: Prepared, preferItemId?: string): string => {
            const found = this.findMatch(p, candidates);
            if (found) {
                this.enrich(found, p, itemUpdates, now);
                return found.id;
            }
            const id = preferItemId ?? v4();
            const created = {
                id,
                mediaType: p.media.mediaType,
                title: p.title,
                titleNorm: p.norm,
                originalTitle: p.media.originalTitle ?? null,
                description: p.media.description ?? null,
                posterUrl: p.media.posterUrl ?? null,
                year: p.year ?? null,
                genres: packGenres(p.media.genres) ?? null,
                durationSecs: p.media.durationSecs ?? null,
                rating: p.media.rating ?? null,
                tmdbId: p.media.tmdbId ?? null,
                imdbId: p.media.imdbId ?? null,
                matchKey: matchKey(p.media.mediaType, p.norm, p.year),
                createdAt: now,
                updatedAt: now,
            };
            newItems.push(created);
            this.index(candidates, created);
            return id;
        };

        const sourceItemValues = (p: Prepared, itemId: string) => ({
            itemId,
            title: p.title,
            categoryExternalId: p.media.categoryExternalId ?? null,
            categoryName: p.media.categoryName ?? null,
            containerExtension: p.media.containerExtension ?? null,
            locator: p.locator,
            metadata: p.media.metadata ? JSON.stringify(p.media.metadata) : null,
            contentHash: p.hash,
            available: true,
            lastSeenRun: this.runId,
            unavailableSince: null,
            updatedAt: now,
        });

        const newRows = fresh.map((p) => ({
            id: v4(),
            sourceId: this.sourceId,
            externalId: p.media.externalId,
            mediaType: p.media.mediaType,
            createdAt: now,
            detailsFetchedAt: null,
            ...sourceItemValues(p, matchOrCreate(p)),
        }));
        const episodePlans: { sourceItemId: string; episodes: ProviderEpisode[] }[] = [];
        fresh.forEach((p, i) => p.media.episodes && episodePlans.push({ sourceItemId: newRows[i].id, episodes: p.media.episodes }));

        const updates: { id: string; values: Record<string, any>; oldItemId: string }[] = [];
        for (const { row, prepared: p } of changed) {
            const newKey = matchKey(p.media.mediaType, p.norm, p.year);
            const oldItem = await this.itemById(row.itemId);
            let itemId = row.itemId;
            if (!oldItem || oldItem.matchKey !== newKey) {
                itemId = matchOrCreate(p);
            } else {
                const sole = await this.isSoleSource(row.itemId, row.id);
                if (sole) this.overwrite(oldItem, p, itemUpdates, now);
                else this.enrich(oldItem, p, itemUpdates, now);
            }
            updates.push({ id: row.id, values: sourceItemValues(p, itemId), oldItemId: row.itemId });
            if (p.media.episodes) episodePlans.push({ sourceItemId: row.id, episodes: p.media.episodes });
        }

        for (const rows of chunk(newItems, INSERT_CHUNK)) await db.insert(items).values(rows);
        for (const [id, values] of itemUpdates) {
            if (!newItems.some((n) => n.id === id)) await db.update(items).set(values).where(eq(items.id, id));
        }
        for (const rows of chunk(newRows, INSERT_CHUNK)) await db.insert(sourceItems).values(rows);
        for (const { id, values } of updates) await db.update(sourceItems).set(values).where(eq(sourceItems.id, id));
        for (const ids of chunk(unchangedIds, 500)) {
            await db.update(sourceItems).set({ lastSeenRun: this.runId, available: true, unavailableSince: null }).where(inArray(sourceItems.id, ids));
        }
        for (const plan of episodePlans) await this.syncEpisodes(plan.sourceItemId, plan.episodes);

        this.counts.added += newRows.length;
        this.counts.updated += updates.length;
        this.counts.unchanged += unchangedIds.length;
    }

    // ---- matching ---------------------------------------------------------------------------------------------

    private async loadCandidates(prepared: Prepared[]) {
        const { db, schema } = await orm();
        const { vodItems: items } = schema;
        const keys = [...new Set(prepared.map((p) => matchKey(p.media.mediaType, p.norm, p.year)))];
        const tmdb = [...new Set(prepared.map((p) => p.media.tmdbId).filter(Boolean))] as string[];
        const imdb = [...new Set(prepared.map((p) => p.media.imdbId).filter(Boolean))] as string[];
        const rows = new Map<string, any>();
        const run = async (condition: any) => {
            for (const row of await db.select().from(items).where(condition)) rows.set(row.id, row);
        };
        for (const part of chunk(keys, 400)) await run(inArray(items.matchKey, part));
        for (const part of chunk(tmdb, 400)) await run(inArray(items.tmdbId, part));
        for (const part of chunk(imdb, 400)) await run(inArray(items.imdbId, part));
        const candidates = { byKey: new Map<string, any[]>(), byTmdb: new Map<string, any>(), byImdb: new Map<string, any>() };
        for (const row of rows.values()) this.index(candidates, row);
        return candidates;
    }

    private index(candidates: { byKey: Map<string, any[]>; byTmdb: Map<string, any>; byImdb: Map<string, any> }, row: any) {
        const list = candidates.byKey.get(row.matchKey) ?? [];
        list.push(row);
        candidates.byKey.set(row.matchKey, list);
        if (row.tmdbId) candidates.byTmdb.set(`${row.mediaType}|${row.tmdbId}`, row);
        if (row.imdbId) candidates.byImdb.set(`${row.mediaType}|${row.imdbId}`, row);
    }

    /**
     * An external id is conclusive. Otherwise the title (normalised), year and media type must all agree, and a
     * candidate whose external ids contradict the record's is never merged. Anything less certain stays separate.
     */
    private findMatch(p: Prepared, candidates: { byKey: Map<string, any[]>; byTmdb: Map<string, any>; byImdb: Map<string, any> }): any | undefined {
        const { tmdbId, imdbId, mediaType } = p.media;
        if (tmdbId && candidates.byTmdb.has(`${mediaType}|${tmdbId}`)) return candidates.byTmdb.get(`${mediaType}|${tmdbId}`);
        if (imdbId && candidates.byImdb.has(`${mediaType}|${imdbId}`)) return candidates.byImdb.get(`${mediaType}|${imdbId}`);
        if (!p.norm) return undefined;
        const compatible = (candidates.byKey.get(matchKey(mediaType, p.norm, p.year)) ?? []).filter(
            (item) => !(tmdbId && item.tmdbId && item.tmdbId !== tmdbId) && !(imdbId && item.imdbId && item.imdbId !== imdbId)
        );
        return compatible[0];
    }

    private enrich(item: any, p: Prepared, updates: Map<string, Record<string, any>>, now: number) {
        const patch: Record<string, any> = { ...(updates.get(item.id) ?? {}) };
        const fill = (field: string, value: any) => {
            if (value != null && value !== '' && (item[field] == null || item[field] === '')) {
                patch[field] = value;
                item[field] = value;
            }
        };
        fill('originalTitle', p.media.originalTitle);
        fill('description', p.media.description);
        fill('posterUrl', p.media.posterUrl);
        fill('genres', packGenres(p.media.genres));
        fill('durationSecs', p.media.durationSecs);
        fill('rating', p.media.rating);
        fill('tmdbId', p.media.tmdbId);
        fill('imdbId', p.media.imdbId);
        if (Object.keys(patch).length) updates.set(item.id, { ...patch, updatedAt: now });
    }

    /** When the source is the item's only provider, its metadata is the item's metadata */
    private overwrite(item: any, p: Prepared, updates: Map<string, Record<string, any>>, now: number) {
        const next = {
            title: p.title,
            description: p.media.description ?? null,
            posterUrl: p.media.posterUrl ?? null,
            genres: packGenres(p.media.genres) ?? null,
            durationSecs: p.media.durationSecs ?? null,
            rating: p.media.rating ?? null,
            tmdbId: p.media.tmdbId ?? item.tmdbId ?? null,
            imdbId: p.media.imdbId ?? item.imdbId ?? null,
            updatedAt: now,
        };
        Object.assign(item, next);
        updates.set(item.id, { ...(updates.get(item.id) ?? {}), ...next });
    }

    private async itemById(id: string): Promise<any | undefined> {
        const { db, schema } = await orm();
        const [row] = await db.select().from(schema.vodItems).where(eq(schema.vodItems.id, id));
        return row;
    }

    private async isSoleSource(itemId: string, sourceItemId: string): Promise<boolean> {
        const { db, schema } = await orm();
        const others = await db
            .select({ id: schema.vodSourceItems.id })
            .from(schema.vodSourceItems)
            .where(and(eq(schema.vodSourceItems.itemId, itemId), ne(schema.vodSourceItems.id, sourceItemId)))
            .limit(1);
        return others.length === 0;
    }

    // ---- episodes ---------------------------------------------------------------------------------------------

    async syncEpisodes(sourceItemId: string, episodes: ProviderEpisode[]): Promise<void> {
        await syncEpisodeRows(sourceItemId, episodes, this.encryptLocators);
    }

    // ---- finishing --------------------------------------------------------------------------------------------

    /**
     * Completes a run. Only after a complete read are items the source no longer offers marked unavailable: a
     * truncated or failed read would otherwise make half the catalogue "disappear".
     */
    async finish(complete: boolean): Promise<void> {
        await this.flush();
        await withWriteLock(async () => {
            const { db, schema } = await orm();
            const { vodSourceItems: si, mediaSourceCategories: cat, vodEpisodes } = schema;
            const now = Date.now();
            const notThisRun = and(eq(si.sourceId, this.sourceId), eq(si.available, true), or(sql`${si.lastSeenRun} is null`, ne(si.lastSeenRun, this.runId)));
            if (complete) {
                const gone: any[] = await db.select({ id: si.id }).from(si).where(notThisRun);
                this.counts.removed = gone.length;
                await db.update(si).set({ available: false, unavailableSince: now }).where(notThisRun);
            }
            // Forget what has been gone for a long time
            const expired = and(eq(si.sourceId, this.sourceId), eq(si.available, false), sql`${si.unavailableSince} < ${now - PURGE_AFTER_MS}`);
            const expiredIds = db.select({ id: si.id }).from(si).where(expired);
            await db.delete(vodEpisodes).where(inArray(vodEpisodes.sourceItemId, expiredIds));
            await db.delete(si).where(expired);

            // Categories: those seen this run, with how many items each holds
            const counts: any[] = await db
                .select({ id: si.categoryExternalId, mediaType: si.mediaType, n: sql<number>`count(*)` })
                .from(si)
                .where(and(eq(si.sourceId, this.sourceId), eq(si.available, true)))
                .groupBy(si.categoryExternalId, si.mediaType);
            const countOf = new Map(counts.map((c) => [`${c.mediaType}|${c.id}`, Number(c.n)]));
            const wanted = new Map<string, ProviderCategory>(this.categories);
            for (const c of counts) {
                if (c.id && !wanted.has(`${c.mediaType}|${c.id}`)) wanted.set(`${c.mediaType}|${c.id}`, { externalId: c.id, name: c.id, mediaType: c.mediaType });
            }
            if (complete) await db.delete(cat).where(eq(cat.sourceId, this.sourceId));
            for (const [k, c] of wanted) {
                const values = { sourceId: this.sourceId, externalId: c.externalId, mediaType: c.mediaType, name: c.name, itemCount: countOf.get(k) ?? 0 };
                const [row] = await db.select({ id: cat.id }).from(cat).where(and(eq(cat.sourceId, this.sourceId), eq(cat.mediaType, c.mediaType), eq(cat.externalId, c.externalId)));
                if (row) await db.update(cat).set(values).where(eq(cat.id, row.id));
                else await db.insert(cat).values({ id: v4(), ...values });
            }

            // Items nobody offers any more
            await db.delete(schema.vodItems).where(sql`not exists (select 1 from vod_source_items s where s.item_id = ${schema.vodItems.id})`);
        });
    }

    async availableCount(): Promise<number> {
        const { db, schema } = await orm();
        const [row] = await db
            .select({ n: sql<number>`count(*)` })
            .from(schema.vodSourceItems)
            .where(and(eq(schema.vodSourceItems.sourceId, this.sourceId), eq(schema.vodSourceItems.available, true)));
        return Number(row?.n ?? 0);
    }
}

/** Inserts, updates and retires the episodes of one source item */
export async function syncEpisodeRows(sourceItemId: string, episodes: ProviderEpisode[], encrypt: boolean): Promise<void> {
    const { db, schema } = await orm();
    const table = schema.vodEpisodes;
    const current: any[] = await db.select().from(table).where(eq(table.sourceItemId, sourceItemId));
    const byExternal = new Map(current.map((row) => [row.externalId, row]));
    const seen = new Set<string>();
    const inserts: any[] = [];
    for (const episode of episodes) {
        if (seen.has(episode.externalId)) continue;
        seen.add(episode.externalId);
        const locatorJson = JSON.stringify(episode.locator ?? {});
        const values = {
            season: episode.season,
            episode: episode.episode,
            title: episode.title ?? null,
            description: episode.description ?? null,
            durationSecs: episode.durationSecs ?? null,
            imageUrl: episode.imageUrl ?? null,
            containerExtension: episode.containerExtension ?? null,
            locator: encrypt ? await secretService.encrypt(locatorJson) : locatorJson,
            available: true,
        };
        const row = byExternal.get(episode.externalId);
        if (row) await db.update(table).set(values).where(eq(table.id, row.id));
        else inserts.push({ id: v4(), sourceItemId, externalId: episode.externalId, ...values });
    }
    for (const rows of chunk(inserts, INSERT_CHUNK)) await db.insert(table).values(rows);
    const gone = current.filter((row) => !seen.has(row.externalId) && row.available).map((row) => row.id);
    for (const ids of chunk(gone, 500)) await db.update(table).set({ available: false }).where(inArray(table.id, ids));
}
