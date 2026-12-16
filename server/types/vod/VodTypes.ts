export type SourceType = 'm3u' | 'xtream';
export type VodMediaType = 'movie' | 'series';
export type VodDownloadMode = 'ffmpeg' | 'strm';
export type SyncResult = 'success' | 'partial' | 'failed' | 'running';
export type ConnectionStatus = 'unknown' | 'ok' | 'error';

export const SOURCE_TYPES: SourceType[] = ['m3u', 'xtream'];

/** Settings of a source that are safe to show to anyone (never credentials or tokens) */
export interface SourceConfig {
    autoSync: boolean;
    /** Minimum hours between scheduled syncs of this source; 0 syncs on every scheduled run */
    syncIntervalHours: number;
    /** Xtream: also catalogue series (episodes are fetched on demand) */
    includeSeries?: boolean;
    /** M3U: also keep entries that look neither clearly live nor clearly VOD */
    includeAmbiguous?: boolean;
    /** http(s) proxy used for everything fetched from this source (catalogue, playback checks, downloads); blank connects directly */
    proxy?: string;
    /** Reserved for per-source overrides of the global download mode */
    downloadMode?: VodDownloadMode;
}

/** Everything that identifies and authenticates against a source. Stored encrypted, never sent to the browser. */
export interface SourceSecret {
    /** M3U playlist URL, or Xtream server URL */
    url: string;
    username?: string;
    password?: string;
}

/** A source with its credentials decrypted: for provider adapters only */
export interface LoadedSource {
    id: string;
    name: string;
    type: SourceType;
    enabled: boolean;
    config: SourceConfig;
    secret: SourceSecret;
}

/** What the API returns for a source: no secrets, with the URL reduced to something recognisable */
export interface SourcePublic {
    id: string;
    name: string;
    type: SourceType;
    enabled: boolean;
    config: SourceConfig;
    displayUrl: string;
    username?: string;
    hasPassword: boolean;
    connectionStatus: ConnectionStatus;
    lastError?: string;
    lastSyncAt?: number;
    lastAttemptAt?: number;
    lastSyncResult?: SyncResult;
    itemCount: number;
    syncing: boolean;
}

export interface ProviderCategory {
    externalId: string;
    name: string;
    mediaType: VodMediaType;
}

/** One title as discovered in a source, before it is matched to the catalogue */
export interface ProviderMedia {
    externalId: string;
    mediaType: VodMediaType;
    title: string;
    originalTitle?: string;
    description?: string;
    posterUrl?: string;
    year?: number;
    genres?: string[];
    durationSecs?: number;
    rating?: number;
    categoryExternalId?: string;
    categoryName?: string;
    tmdbId?: string;
    imdbId?: string;
    containerExtension?: string;
    /** What the adapter needs to rebuild the playback URL later. Never a resolved/temporary URL. */
    locator: Record<string, any>;
    /** Provider specific extras, kept for future improvements (classification, group, raw ids...) */
    metadata?: Record<string, any>;
    episodes?: ProviderEpisode[];
}

export interface ProviderEpisode {
    externalId: string;
    season: number;
    episode: number;
    title?: string;
    description?: string;
    durationSecs?: number;
    imageUrl?: string;
    containerExtension?: string;
    locator: Record<string, any>;
}

export interface TestConnectionResult {
    ok: boolean;
    message: string;
    info?: Record<string, string | number | boolean | undefined>;
}

export interface SyncStats {
    seen: number;
    skipped: number;
    warnings: string[];
    truncated: boolean;
    /** Part of the catalogue could not be read, so what is missing must not be treated as removed */
    partial?: boolean;
}

/** Receives what a provider finds. Implemented by the catalogue, so providers never touch the database. */
export interface SyncSink {
    category(category: ProviderCategory): void;
    media(media: ProviderMedia): Promise<void>;
}

export interface SyncContext {
    sink: SyncSink;
    maxItems: number;
    signal?: AbortSignal;
}

export interface ResolvedPlayback {
    /** Final, validated http(s) URL that can be fetched right now */
    url: string;
    headers: Record<string, string>;
    /** True when the URL had to be obtained through a redirect and is therefore likely to be short lived */
    temporary: boolean;
    /** The URL that is stable enough to keep (original source URL, after stripping nothing), for STRM files */
    stableUrl: string;
    contentType?: string;
    contentLength?: number;
    acceptsRanges?: boolean;
    containerExtension?: string;
}

export interface PlaybackTarget {
    locator: Record<string, any>;
    containerExtension?: string;
    mediaType: VodMediaType;
}

export interface MediaDetails {
    description?: string;
    posterUrl?: string;
    genres?: string[];
    durationSecs?: number;
    rating?: number;
    year?: number;
    tmdbId?: string;
    imdbId?: string;
    originalTitle?: string;
    episodes?: ProviderEpisode[];
    metadata?: Record<string, any>;
}

/** The consistent interface every source type implements; nothing outside an adapter knows how a source works */
export interface VodProvider {
    readonly type: SourceType;
    testConnection(source: LoadedSource): Promise<TestConnectionResult>;
    synchronise(source: LoadedSource, context: SyncContext): Promise<SyncStats>;
    getCategories(source: LoadedSource): Promise<ProviderCategory[]>;
    getMedia(source: LoadedSource, options?: { categoryId?: string; limit?: number }): AsyncIterable<ProviderMedia>;
    getMediaDetails(source: LoadedSource, target: PlaybackTarget & { externalId: string }): Promise<MediaDetails>;
    /** The URL a player/downloader would use, without contacting the provider */
    buildPlaybackUrl(source: LoadedSource, target: PlaybackTarget): string;
    resolvePlaybackUrl(source: LoadedSource, target: PlaybackTarget): Promise<ResolvedPlayback>;
}
