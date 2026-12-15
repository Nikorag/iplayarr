import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const kvStore = sqliteTable('kv_store', {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
});

export const sessions = sqliteTable('sessions', {
    sid: text('sid').primaryKey(),
    data: text('data').notNull(),
    expiresAt: integer('expires_at').notNull(),
});

export const queueEntries = sqliteTable(
    'queue_entries',
    {
        id: integer('id').primaryKey({ autoIncrement: true }),
        queue: text('queue').notNull(),
        data: text('data').notNull(),
    },
    (t) => [index('queue_entries_queue_idx').on(t.queue, t.id)]
);

export const meta = sqliteTable('meta', {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
});

// ---- VOD sources and catalogue -------------------------------------------------------------------------------

export const mediaSources = sqliteTable('media_sources', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** Non-secret settings as JSON */
    config: text('config').notNull(),
    /** Encrypted JSON: URL, username, password */
    secret: text('secret').notNull(),
    connectionStatus: text('connection_status').notNull().default('unknown'),
    lastError: text('last_error'),
    lastSyncAt: integer('last_sync_at'),
    lastAttemptAt: integer('last_attempt_at'),
    lastSyncResult: text('last_sync_result'),
    itemCount: integer('item_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
});

export const mediaSourceCategories = sqliteTable(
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

export const vodItems = sqliteTable(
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
        rating: real('rating'),
        tmdbId: text('tmdb_id'),
        imdbId: text('imdb_id'),
        /** mediaType|normalised title|year, used to find the same title offered by another source */
        matchKey: text('match_key').notNull(),
        createdAt: integer('created_at').notNull(),
        updatedAt: integer('updated_at').notNull(),
    },
    (t) => [
        index('vod_items_match_key_idx').on(t.matchKey),
        index('vod_items_title_norm_idx').on(t.titleNorm),
        index('vod_items_tmdb_idx').on(t.tmdbId),
        index('vod_items_imdb_idx').on(t.imdbId),
        index('vod_items_type_year_idx').on(t.mediaType, t.year),
    ]
);

export const vodSourceItems = sqliteTable(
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
        available: integer('available', { mode: 'boolean' }).notNull().default(true),
        lastSeenRun: text('last_seen_run'),
        unavailableSince: integer('unavailable_since'),
        detailsFetchedAt: integer('details_fetched_at'),
        createdAt: integer('created_at').notNull(),
        updatedAt: integer('updated_at').notNull(),
    },
    (t) => [
        uniqueIndex('vod_source_items_source_external').on(t.sourceId, t.mediaType, t.externalId),
        index('vod_source_items_item_idx').on(t.itemId),
        index('vod_source_items_source_avail_idx').on(t.sourceId, t.available),
        index('vod_source_items_category_idx').on(t.sourceId, t.categoryExternalId),
    ]
);

export const vodEpisodes = sqliteTable(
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
        available: integer('available', { mode: 'boolean' }).notNull().default(true),
    },
    (t) => [
        uniqueIndex('vod_episodes_unique').on(t.sourceItemId, t.externalId),
        index('vod_episodes_order_idx').on(t.sourceItemId, t.season, t.episode),
    ]
);

export const vodSyncRuns = sqliteTable(
    'vod_sync_runs',
    {
        id: text('id').primaryKey(),
        sourceId: text('source_id').notNull(),
        trigger: text('trigger').notNull(),
        startedAt: integer('started_at').notNull(),
        finishedAt: integer('finished_at'),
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
