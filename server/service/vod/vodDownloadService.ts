import { IplayarrParameter } from '../../types/IplayarrParameters';
import { VideoType } from '../../types/IPlayerSearchResult';
import { VodJob } from '../../types/vod/VodJob';
import { VodDownloadMode } from '../../types/vod/VodTypes';
import { getBasePath } from '../../utils/basePath';
import configService from '../configService';
import queueService from '../queueService';
import catalogueService from './catalogueService';
import secretService from './secretService';
import vodArrService from './vodArrService';
import { vodNaming } from './vodNaming';

export class VodRequestError extends Error {
    constructor(
        message: string,
        readonly status = 400
    ) {
        super(message);
    }
}

export const queuePidFor = (sourceItemId: string, episodeId?: string): string => `vod-${episodeId ?? sourceItemId}`;

/** The mode a download will use: a per-source override if one is ever set, otherwise the global setting */
export async function modeFor(sourceMode?: VodDownloadMode): Promise<VodDownloadMode> {
    if (sourceMode === 'ffmpeg' || sourceMode === 'strm') return sourceMode;
    return (await configService.getParameter(IplayarrParameter.VOD_DOWNLOAD_MODE)) === 'strm' ? 'strm' : 'ffmpeg';
}

/** Name and folders the result will have, shared by queueing and by the download itself */
export function namingFor(target: NonNullable<Awaited<ReturnType<typeof catalogueService.getPlayTarget>>>) {
    return vodNaming({
        mediaType: target.row.mediaType,
        title: target.item?.title ?? target.row.title,
        year: target.item?.year,
        season: target.episode?.season,
        episode: target.episode?.episode,
        episodeTitle: target.episode?.title,
    });
}

const vodDownloadService = {
    /** Puts one film or episode, from one chosen source, on the shared download queue */
    async enqueue(sourceItemId: string, episodeId?: string): Promise<{ pid: string; mode: VodDownloadMode; name: string }> {
        let target;
        try {
            target = await catalogueService.getPlayTarget(sourceItemId, episodeId);
        } catch (error: any) {
            throw new VodRequestError(error.message);
        }
        if (!target) throw new VodRequestError('That source option no longer exists', 404);
        if (!target.source.enabled) throw new VodRequestError('This source is disabled');
        if (!target.available) throw new VodRequestError('This item is no longer offered by the source');

        const mode = await modeFor(target.source.config.downloadMode);
        if (mode === 'strm' && (await configService.getParameter(IplayarrParameter.VOD_STRM_URL)) === 'managed') {
            const base = (await configService.getParameter(IplayarrParameter.VOD_PLAYBACK_BASE_URL)) as string | undefined;
            if (!base) throw new VodRequestError('Set the iPlayarr address that players can reach in Settings to use managed STRM links');
        }
        const { name } = namingFor(target);
        const pid = queuePidFor(sourceItemId, episodeId);
        const job: VodJob = { itemId: target.row.itemId, sourceItemId, episodeId, mode };
        const type = target.row.mediaType === 'movie' ? VideoType.MOVIE : VideoType.TV;
        if (!queueService.addToQueue(pid, name, type, undefined, undefined, job)) {
            throw new VodRequestError('That item is already in the download queue', 409);
        }
        return { pid, mode, name };
    },

    /**
     * A grab from Sonarr/Radarr (their NZB names a "vod-" pid). Always FFmpeg, whatever the global mode, because they
     * can only import real media files. Returns false if the item can't be queued, so the grab is reported as failed.
     */
    async enqueueFromArr(pid: string, nzbName: string, type: VideoType, appId?: string, category?: string): Promise<boolean> {
        const ids = await vodArrService.resolvePid(pid);
        if (!ids) return false;
        const target = await catalogueService.getPlayTarget(ids.sourceItemId, ids.episodeId).catch(() => undefined);
        if (!target || !target.source.enabled || !target.available) return false;
        const job: VodJob = { itemId: target.row.itemId, sourceItemId: ids.sourceItemId, episodeId: ids.episodeId, mode: 'ffmpeg', arr: true };
        // Already queued counts as success: the grab is being handled
        queueService.addToQueue(pid, nzbName, type, appId, category, job);
        return true;
    },

    /** iPlayarr's own playback endpoint for an item: it finds the provider's current URL whenever it is played */
    async managedPlaybackUrl(sourceItemId: string, episodeId?: string): Promise<string> {
        const base = ((await configService.getParameter(IplayarrParameter.VOD_PLAYBACK_BASE_URL)) as string | undefined)?.replace(/\/+$/, '');
        if (!base) throw new Error('VOD_PLAYBACK_BASE_URL is not set');
        const signature = await secretService.sign(`${sourceItemId}:${episodeId ?? ''}`);
        const query = new URLSearchParams({ ...(episodeId ? { e: episodeId } : {}), t: signature });
        return `${base}${getBasePath()}/vod/play/${encodeURIComponent(sourceItemId)}?${query.toString()}`;
    },
};

export default vodDownloadService;
