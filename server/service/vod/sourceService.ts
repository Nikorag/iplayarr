import { and, eq, inArray, sql } from 'drizzle-orm';
import { v4 } from 'uuid';

import { getDatabase } from '../../db/database';
import {
    ConnectionStatus,
    LoadedSource,
    SOURCE_TYPES,
    SourceConfig,
    SourcePublic,
    SourceSecret,
    SourceType,
    SyncResult,
    TestConnectionResult,
} from '../../types/vod/VodTypes';
import { parseHttpUrl, parseProxyUrl, redactUrl, UnsafeUrlError } from '../../utils/safeHttp';
import { normaliseServerUrl } from './providers/xtreamProvider';
import secretService from './secretService';

export interface SourceInput {
    name?: string;
    type?: string;
    enabled?: boolean;
    url?: string;
    username?: string;
    /** Omitted or empty keeps the stored password */
    password?: string;
    config?: Partial<SourceConfig>;
}

export class SourceValidationError extends Error {
    constructor(readonly fields: Record<string, string>) {
        super(Object.values(fields)[0] ?? 'Invalid source');
    }
}

const DEFAULT_CONFIG: SourceConfig = { autoSync: true, syncIntervalHours: 0, includeSeries: true, includeAmbiguous: false };

const orm = async () => (await getDatabase()).orm();

const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
    try {
        return text ? (JSON.parse(text) as T) : fallback;
    } catch {
        return fallback;
    }
};

function toPublic(row: any, secret: SourceSecret | undefined, syncing: boolean): SourcePublic {
    return {
        id: row.id,
        name: row.name,
        type: row.type,
        enabled: Boolean(row.enabled),
        config: { ...DEFAULT_CONFIG, ...parseJson<Partial<SourceConfig>>(row.config, {}) },
        // Playlist URLs carry tokens: show where it points, never the query or credentials
        displayUrl: secret ? redactUrl(secret.url) : '',
        username: secret?.username,
        hasPassword: Boolean(secret?.password),
        connectionStatus: row.connectionStatus as ConnectionStatus,
        lastError: row.lastError ?? undefined,
        lastSyncAt: row.lastSyncAt ?? undefined,
        lastAttemptAt: row.lastAttemptAt ?? undefined,
        lastSyncResult: (row.lastSyncResult ?? undefined) as SyncResult | undefined,
        itemCount: row.itemCount ?? 0,
        syncing,
    };
}

const isRunning = (id: string): boolean => runningSyncs.has(id);
/** Maintained by the sync service; kept here so listing sources can report it without a circular import */
export const runningSyncs = new Set<string>();

async function readSecret(row: any): Promise<SourceSecret | undefined> {
    try {
        return await secretService.decryptJson<SourceSecret>(row.secret);
    } catch {
        return undefined;
    }
}

function validate(input: SourceInput, existing?: LoadedSource): { name: string; type: SourceType; secret: SourceSecret; config: SourceConfig; enabled: boolean } {
    const errors: Record<string, string> = {};
    const name = (input.name ?? existing?.name ?? '').trim();
    if (!name) errors.name = 'Please give the source a name';
    else if (name.length > 100) errors.name = 'The name is too long (100 characters at most)';

    const type = (input.type ?? existing?.type) as SourceType;
    if (!SOURCE_TYPES.includes(type)) errors.type = 'Source type must be m3u or xtream';
    if (existing && input.type && input.type !== existing.type) errors.type = 'The type of an existing source cannot be changed';

    let url = (input.url?.trim() || existing?.secret.url || '').trim();
    let username = input.username !== undefined ? input.username.trim() : existing?.secret.username;
    let password = input.password ? input.password : existing?.secret.password;
    if (!url) {
        errors.url = type === 'xtream' ? 'Please provide the server URL' : 'Please provide the playlist URL';
    } else {
        try {
            // The host the administrator types in may be on their own network; link-local/metadata ranges never are OK
            const parsed = parseHttpUrl(url, { trustedHosts: [new URL(url).hostname.toLowerCase()] });
            if (type === 'xtream') {
                // Accept a pasted get.php link and take the credentials out of it
                if (!username && parsed.searchParams.get('username')) username = parsed.searchParams.get('username')!;
                if (!password && parsed.searchParams.get('password')) password = parsed.searchParams.get('password')!;
                url = normaliseServerUrl(url);
            }
        } catch (error: any) {
            errors.url = error instanceof UnsafeUrlError ? error.message : 'Please provide a valid http(s) URL';
        }
    }
    if (type === 'xtream') {
        if (!username) errors.username = 'Please provide the username';
        if (!password) errors.password = 'Please provide the password';
    }
    const config: SourceConfig = { ...DEFAULT_CONFIG, ...(existing?.config ?? {}), ...(input.config ?? {}) };
    const interval = Number(config.syncIntervalHours);
    if (!Number.isFinite(interval) || interval < 0 || interval > 24 * 30) errors.syncIntervalHours = 'Sync interval must be between 0 and 720 hours';
    config.syncIntervalHours = interval;
    config.autoSync = config.autoSync !== false;
    config.proxy = typeof config.proxy === 'string' ? config.proxy.trim() : '';
    if (config.proxy) {
        try {
            parseProxyUrl(config.proxy);
        } catch (error: any) {
            errors.proxy = error.message;
        }
    } else {
        delete config.proxy;
    }
    if (config.downloadMode && !['ffmpeg', 'strm'].includes(config.downloadMode)) delete config.downloadMode;

    if (Object.keys(errors).length) throw new SourceValidationError(errors);
    return {
        name,
        type,
        secret: { url, username: username || undefined, password: password || undefined },
        config,
        enabled: input.enabled ?? existing?.enabled ?? true,
    };
}

const sourceService = {
    async list(): Promise<SourcePublic[]> {
        const { db, schema } = await orm();
        const rows: any[] = await db.select().from(schema.mediaSources).orderBy(schema.mediaSources.createdAt);
        return Promise.all(rows.map(async (row) => toPublic(row, await readSecret(row), isRunning(row.id))));
    },

    async get(id: string): Promise<SourcePublic | undefined> {
        const { db, schema } = await orm();
        const [row] = await db.select().from(schema.mediaSources).where(eq(schema.mediaSources.id, id));
        return row ? toPublic(row, await readSecret(row), isRunning(id)) : undefined;
    },

    /** Credentials decrypted: for provider adapters only, never for an API response */
    async load(id: string): Promise<LoadedSource | undefined> {
        const { db, schema } = await orm();
        const [row] = await db.select().from(schema.mediaSources).where(eq(schema.mediaSources.id, id));
        if (!row) return undefined;
        const secret = await secretService.decryptJson<SourceSecret>(row.secret);
        return {
            id: row.id,
            name: row.name,
            type: row.type,
            enabled: Boolean(row.enabled),
            config: { ...DEFAULT_CONFIG, ...parseJson<Partial<SourceConfig>>(row.config, {}) },
            secret,
        };
    },

    /** Validates a form without saving it, filling gaps from the stored source when editing */
    async prepare(input: SourceInput, existingId?: string): Promise<LoadedSource> {
        const existing = existingId ? await sourceService.load(existingId) : undefined;
        if (existingId && !existing) throw new SourceValidationError({ id: 'Source not found' });
        const valid = validate(input, existing);
        return { id: existingId ?? 'unsaved', ...valid };
    },

    async create(input: SourceInput): Promise<SourcePublic> {
        const valid = validate(input);
        const { db, schema } = await orm();
        const now = Date.now();
        const row = {
            id: v4(),
            name: valid.name,
            type: valid.type,
            enabled: valid.enabled,
            config: JSON.stringify(valid.config),
            secret: await secretService.encryptJson(valid.secret),
            connectionStatus: 'unknown',
            itemCount: 0,
            createdAt: now,
            updatedAt: now,
        };
        await db.insert(schema.mediaSources).values(row);
        return (await sourceService.get(row.id))!;
    },

    async update(id: string, input: SourceInput): Promise<SourcePublic | undefined> {
        const existing = await sourceService.load(id);
        if (!existing) return undefined;
        const valid = validate(input, existing);
        const { db, schema } = await orm();
        const credentialsChanged = valid.secret.url !== existing.secret.url || valid.secret.username !== existing.secret.username || valid.secret.password !== existing.secret.password;
        await db
            .update(schema.mediaSources)
            .set({
                name: valid.name,
                enabled: valid.enabled,
                config: JSON.stringify(valid.config),
                secret: await secretService.encryptJson(valid.secret),
                ...(credentialsChanged ? { connectionStatus: 'unknown', lastError: null } : {}),
                updatedAt: Date.now(),
            })
            .where(eq(schema.mediaSources.id, id));
        return sourceService.get(id);
    },

    async setEnabled(id: string, enabled: boolean): Promise<boolean> {
        const { db, schema } = await orm();
        const result = await db.update(schema.mediaSources).set({ enabled, updatedAt: Date.now() }).where(eq(schema.mediaSources.id, id)).returning({ id: schema.mediaSources.id });
        return result.length > 0;
    },

    /**
     * Removes the source with everything it contributed. A catalogue entry is only deleted if no other source
     * still offers it, so a film available from two sources survives losing one.
     */
    async remove(id: string): Promise<boolean> {
        const { db, schema } = await orm();
        const [row] = await db.select({ id: schema.mediaSources.id }).from(schema.mediaSources).where(eq(schema.mediaSources.id, id));
        if (!row) return false;
        const owned = db.select({ id: schema.vodSourceItems.id }).from(schema.vodSourceItems).where(eq(schema.vodSourceItems.sourceId, id));
        await db.delete(schema.vodEpisodes).where(inArray(schema.vodEpisodes.sourceItemId, owned));
        await db.delete(schema.vodSourceItems).where(eq(schema.vodSourceItems.sourceId, id));
        await db.delete(schema.mediaSourceCategories).where(eq(schema.mediaSourceCategories.sourceId, id));
        await db.delete(schema.vodSyncRuns).where(eq(schema.vodSyncRuns.sourceId, id));
        await db.delete(schema.mediaSources).where(eq(schema.mediaSources.id, id));
        await sourceService.deleteOrphans();
        return true;
    },

    async deleteOrphans(): Promise<void> {
        const { db, schema } = await orm();
        await db
            .delete(schema.vodItems)
            .where(sql`not exists (select 1 from vod_source_items s where s.item_id = ${schema.vodItems.id})`);
    },

    async recordTest(id: string, result: TestConnectionResult): Promise<void> {
        const { db, schema } = await orm();
        await db
            .update(schema.mediaSources)
            .set({ connectionStatus: result.ok ? 'ok' : 'error', lastError: result.ok ? null : result.message })
            .where(eq(schema.mediaSources.id, id));
    },

    async markSync(
        id: string,
        fields: { lastAttemptAt?: number; lastSyncAt?: number; lastSyncResult?: SyncResult; lastError?: string | null; itemCount?: number; connectionStatus?: ConnectionStatus }
    ): Promise<void> {
        const { db, schema } = await orm();
        await db.update(schema.mediaSources).set(fields).where(eq(schema.mediaSources.id, id));
    },

    /** A restart mid-sync leaves a source claiming to be syncing for ever: say that it was interrupted */
    async recoverInterrupted(): Promise<void> {
        const { db, schema } = await orm();
        await db.update(schema.mediaSources).set({ lastSyncResult: 'failed', lastError: 'Synchronisation was interrupted by a restart' }).where(eq(schema.mediaSources.lastSyncResult, 'running'));
        await db.update(schema.vodSyncRuns).set({ result: 'failed', error: 'Interrupted by a restart', finishedAt: Date.now() }).where(eq(schema.vodSyncRuns.result, 'running'));
    },

    async listEnabledIds(): Promise<string[]> {
        const { db, schema } = await orm();
        const rows = await db.select({ id: schema.mediaSources.id }).from(schema.mediaSources).where(and(eq(schema.mediaSources.enabled, true)));
        return rows.map((row: any) => row.id);
    },
};

export default sourceService;
