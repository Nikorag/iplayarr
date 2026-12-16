import { bigint, boolean, doublePrecision, index, integer, pgTable, serial, text, uniqueIndex } from 'drizzle-orm/pg-core';

export const kvStore = pgTable('kv_store', {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
});

export const sessions = pgTable('sessions', {
    sid: text('sid').primaryKey(),
    data: text('data').notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const queueEntries = pgTable(
    'queue_entries',
    {
        id: serial('id').primaryKey(),
        queue: text('queue').notNull(),
        data: text('data').notNull(),
    },
    (t) => [index('queue_entries_queue_idx').on(t.queue, t.id)]
);

export const meta = pgTable('meta', {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
});

// ---- VOD sources and catalogue -------------------------------------------------------------------------------

export const mediaSources = pgTable('media_sources', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** Non-secret settings as JSON */
    config: text('config').notNull(),
    /** Encrypted JSON: URL, username, password */
    secret: text('secret').notNull(),
    connectionStatus: text('connection_status').notNull().default('unknown'),
    lastError: text('last_error'),
    lastSyncAt: bigint('last_sync_at', { mode: 'number' }),
    lastAttemptAt: bigint('last_attempt_at', { mode: 'number' }),
    lastSyncResult: text('last_sync_result'),
    itemCount: integer('item_count').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const mediaSourceCategories = pgTable(
    'media_source_categories',
    {
        id: text('id').primaryKey(),
        sourceId: text('source_id').notNull(),
        externalId: text('external_id').notNull(),
        mediaType: text('media_type').notNull(),
        name: text('name').notNull(),
        itemCount: integer('item_count').notNull().default(0),
    },
    (t) => [uniqueIndex('media_source_categories_unique').on(t.sourceId, t.mediaType, t.externalId)]
);

export const vodItems = pgTable(
    'vod_items',
    {
        id: text('id').primaryKey(),
        mediaType: text('media_type').notNull(),
        title: text('title').notNull(),
        titleNorm: text('title_norm').notNull(),
        originalTitle: text('original_title'),
        description: text('description'),
        posterUrl: text('poster_url'),
        year: integer('year'),
        /** Genres wrapped in pipes ("|Action|Drama|") so that one can be matched exactly with LIKE */
        genres: text('genres'),
        durationSecs: integer('duration_secs'),
        rating: doublePrecision('rating'),
        tmdbId: text('tmdb_id'),
        imdbId: text('imdb_id'),
        /** mediaType|normalised title|year, used to find the same title offered by another source */
        matchKey: text('match_key').notNull(),
        createdAt: bigint('created_at', { mode: 'number' }).notNull(),
        updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    },
    (t) => [
        index('vod_items_match_key_idx').on(t.matchKey),
        index('vod_items_title_norm_idx').on(t.titleNorm),
        index('vod_items_tmdb_idx').on(t.tmdbId),
        index('vod_items_imdb_idx').on(t.imdbId),
        index('vod_items_type_year_idx').on(t.mediaType, t.year),
    ]
);

export const vodSourceItems = pgTable(
    'vod_source_items',
    {
        id: text('id').primaryKey(),
        sourceId: text('source_id').notNull(),
        itemId: text('item_id').notNull(),
        externalId: text('external_id').notNull(),
        mediaType: text('media_type').notNull(),
        title: text('title').notNull(),
        categoryExternalId: text('category_external_id'),
        categoryName: text('category_name'),
        containerExtension: text('container_extension'),
        /** What the provider adapter needs to rebuild the playback URL. Encrypted: it can hold tokens. */
        locator: text('locator').notNull(),
        /** Provider specific metadata as JSON (classification, raw group, ids...) */
        metadata: text('metadata'),
        contentHash: text('content_hash').notNull(),
        available: boolean('available').notNull().default(true),
        lastSeenRun: text('last_seen_run'),
        unavailableSince: bigint('unavailable_since', { mode: 'number' }),
        detailsFetchedAt: bigint('details_fetched_at', { mode: 'number' }),
        createdAt: bigint('created_at', { mode: 'number' }).notNull(),
        updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    },
    (t) => [
        uniqueIndex('vod_source_items_source_external').on(t.sourceId, t.mediaType, t.externalId),
        index('vod_source_items_item_idx').on(t.itemId),
        index('vod_source_items_source_avail_idx').on(t.sourceId, t.available),
        index('vod_source_items_category_idx').on(t.sourceId, t.categoryExternalId),
    ]
);

export const vodEpisodes = pgTable(
    'vod_episodes',
    {
        id: text('id').primaryKey(),
        sourceItemId: text('source_item_id').notNull(),
        externalId: text('external_id').notNull(),
        season: integer('season').notNull(),
        episode: integer('episode').notNull(),
        title: text('title'),
        description: text('description'),
        durationSecs: integer('duration_secs'),
        imageUrl: text('image_url'),
        containerExtension: text('container_extension'),
        locator: text('locator').notNull(),
        available: boolean('available').notNull().default(true),
    },
    (t) => [
        uniqueIndex('vod_episodes_unique').on(t.sourceItemId, t.externalId),
        index('vod_episodes_order_idx').on(t.sourceItemId, t.season, t.episode),
    ]
);

export const vodSyncRuns = pgTable(
    'vod_sync_runs',
    {
        id: text('id').primaryKey(),
        sourceId: text('source_id').notNull(),
        trigger: text('trigger').notNull(),
        startedAt: bigint('started_at', { mode: 'number' }).notNull(),
        finishedAt: bigint('finished_at', { mode: 'number' }),
        result: text('result').notNull(),
        seen: integer('seen').notNull().default(0),
        added: integer('added').notNull().default(0),
        updated: integer('updated').notNull().default(0),
        unchanged: integer('unchanged').notNull().default(0),
        removed: integer('removed').notNull().default(0),
        skipped: integer('skipped').notNull().default(0),
        error: text('error'),
        warnings: text('warnings'),
    },
    (t) => [index('vod_sync_runs_source_idx').on(t.sourceId, t.startedAt)]
);
