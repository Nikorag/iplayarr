import { and, desc, eq, notInArray } from 'drizzle-orm';
import pLimit from 'p-limit';
import { v4 } from 'uuid';

import { getDatabase } from '../../db/database';
import { IplayarrParameter } from '../../types/IplayarrParameters';
import { SyncResult } from '../../types/vod/VodTypes';
import { scrubMessage } from '../../utils/safeHttp';
import configService from '../configService';
import loggingService from '../loggingService';
import socketService from '../socketService';
import { SourceIngest } from './catalogueIngest';
import { getProvider } from './providers';
import sourceService, { runningSyncs } from './sourceService';
import { isVodEnabled } from './vodFeature';

const MAX_RUNS_KEPT = 20;
const SYNC_TIMEOUT_MS = 60 * 60 * 1000;

export interface SyncSummary {
    sourceId: string;
    result: SyncResult;
    seen: number;
    added: number;
    updated: number;
    unchanged: number;
    removed: number;
    skipped: number;
    warnings: string[];
    error?: string;
}

const intSetting = async (parameter: IplayarrParameter, fallback: number, min = 1): Promise<number> => {
    const value = parseInt((await configService.getParameter(parameter)) as string);
    return isNaN(value) || value < min ? fallback : value;
};

const syncService = {
    isRunning: (sourceId: string): boolean => runningSyncs.has(sourceId),

    /**
     * Reads a source's catalogue into the local catalogue. Never downloads media. Safe to repeat: unchanged
     * records are recognised by hash and only touched to say they are still offered.
     */
    async syncSource(sourceId: string, trigger: 'manual' | 'scheduled' = 'manual'): Promise<SyncSummary> {
        if (runningSyncs.has(sourceId)) throw new Error('This source is already being synchronised');
        const source = await sourceService.load(sourceId);
        if (!source) throw new Error('Source not found');
        if (!source.enabled) throw new Error('This source is disabled. Enable it to synchronise.');

        runningSyncs.add(sourceId);
        const runId = v4();
        const startedAt = Date.now();
        const { db, schema } = await getDatabase().then((d) => d.orm());
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), SYNC_TIMEOUT_MS);
        const summary: SyncSummary = { sourceId, result: 'failed', seen: 0, added: 0, updated: 0, unchanged: 0, removed: 0, skipped: 0, warnings: [] };
        const emit = (status: string) => socketService.emit('vod_sync', { sourceId, status });

        try {
            await db.insert(schema.vodSyncRuns).values({ id: runId, sourceId, trigger, startedAt, result: 'running' });
            await sourceService.markSync(sourceId, { lastAttemptAt: startedAt, lastSyncResult: 'running' });
            emit('running');
            loggingService.log(`VOD: synchronising '${source.name}'`);

            const ingest = new SourceIngest(sourceId, runId, source.type === 'm3u');
            const provider = getProvider(source.type);
            let outcome;
            let failure: Error | undefined;
            try {
                outcome = await provider.synchronise(source, {
                    sink: ingest,
                    maxItems: await intSetting(IplayarrParameter.VOD_MAX_ITEMS_PER_SOURCE, 250000),
                    signal: abort.signal,
                });
            } catch (error: any) {
                failure = error;
            }
            const complete = !failure && !outcome?.partial && !outcome?.truncated;
            await ingest.finish(complete);

            const ingested = ingest.counts.added + ingest.counts.updated + ingest.counts.unchanged;
            Object.assign(summary, ingest.counts, { seen: outcome?.seen ?? ingested, skipped: outcome?.skipped ?? 0, warnings: outcome?.warnings ?? [] });
            if (failure) {
                summary.error = scrubMessage(failure.message, [source.secret.password, source.secret.username, source.secret.url]);
                summary.result = ingested > 0 ? 'partial' : 'failed';
            } else {
                summary.result = outcome?.partial ? 'partial' : 'success';
                if (outcome?.partial) summary.error = summary.warnings[0];
            }

            const finishedAt = Date.now();
            await sourceService.markSync(sourceId, {
                lastSyncResult: summary.result,
                lastSyncAt: summary.result === 'failed' ? undefined : finishedAt,
                lastError: summary.error ?? null,
                itemCount: await ingest.availableCount(),
                connectionStatus: summary.result === 'failed' ? 'error' : 'ok',
            });
            await db.update(schema.vodSyncRuns).set({
                finishedAt, result: summary.result, seen: summary.seen, added: summary.added, updated: summary.updated,
                unchanged: summary.unchanged, removed: summary.removed, skipped: summary.skipped,
                error: summary.error ?? null, warnings: JSON.stringify(summary.warnings),
            }).where(eq(schema.vodSyncRuns.id, runId));
            await syncService.trimRuns(sourceId);
            loggingService.log(
                `VOD: '${source.name}' ${summary.result}: ${summary.added} added, ${summary.updated} updated, ${summary.unchanged} unchanged, ${summary.removed} no longer offered${summary.error ? ` (${summary.error})` : ''}`
            );
        } catch (error: any) {
            // Bookkeeping itself failed: still leave the source in a sensible state
            summary.result = 'failed';
            summary.error = scrubMessage(error?.message ?? String(error), [source.secret.password, source.secret.username, source.secret.url]);
            loggingService.error(`VOD: synchronising '${source.name}' failed: ${summary.error}`);
            await sourceService.markSync(sourceId, { lastSyncResult: 'failed', lastError: summary.error }).catch(() => undefined);
            await db.update(schema.vodSyncRuns).set({ finishedAt: Date.now(), result: 'failed', error: summary.error }).where(eq(schema.vodSyncRuns.id, runId)).catch(() => undefined);
        } finally {
            clearTimeout(timer);
            runningSyncs.delete(sourceId);
            emit(summary.result);
        }
        return summary;
    },

    async trimRuns(sourceId: string): Promise<void> {
        const { db, schema } = (await getDatabase()).orm();
        const runs = schema.vodSyncRuns;
        const keep: any[] = await db.select({ id: runs.id }).from(runs).where(eq(runs.sourceId, sourceId)).orderBy(desc(runs.startedAt)).limit(MAX_RUNS_KEPT);
        if (keep.length === MAX_RUNS_KEPT) {
            await db.delete(runs).where(and(eq(runs.sourceId, sourceId), notInArray(runs.id, keep.map((row) => row.id))));
        }
    },

    /** Scheduled entry point: every enabled, auto-syncing source that is due, a few at a time, independently */
    async syncDueSources(trigger: 'scheduled' | 'manual' = 'scheduled'): Promise<SyncSummary[]> {
        if (!(await isVodEnabled())) return [];
        const sources = (await sourceService.list()).filter((s) => s.enabled && (trigger === 'manual' || s.config.autoSync));
        const due = sources.filter((s) => {
            if (trigger === 'manual' || !s.config.syncIntervalHours) return true;
            return !s.lastAttemptAt || Date.now() - s.lastAttemptAt >= s.config.syncIntervalHours * 3600_000 - 60_000;
        });
        const limit = pLimit(await intSetting(IplayarrParameter.VOD_SYNC_CONCURRENCY, 2));
        return Promise.all(
            due.map((source) =>
                limit(() =>
                    syncService.syncSource(source.id, trigger).catch((error): SyncSummary => ({
                        sourceId: source.id, result: 'failed', seen: 0, added: 0, updated: 0, unchanged: 0, removed: 0, skipped: 0, warnings: [], error: error?.message,
                    }))
                )
            )
        );
    },
};

export default syncService;
