import { getQuery, H3Event } from 'h3';

import { EndpointDirectory } from '../../constants/EndpointDirectory';
import configService from '../../service/configService';
import historyService from '../../service/historyService';
import queueService from '../../service/queueService';
import { IplayarrParameter } from '../../types/IplayarrParameters';
import { QueueEntry } from '../../types/QueueEntry';
import {
    queueEntrySkeleton,
    QueueEntryStatus,
    queueSkeleton,
    QueueStatus,
    SabNZBDQueueResponse,
    SabNZBQueueEntry,
} from '../../types/responses/sabnzbd/QueueResponse';
import { TrueFalseResponse } from '../../types/responses/sabnzbd/TrueFalseResponse';
import { formatBytes, formatSabnzbdSpeedKbps } from '../../utils/formatters';
import { AbstractSabNZBDActionEndpoint, ActionQueryString } from './AbstractSabNZBDActionEndpoint';


const actionDirectory: EndpointDirectory = {
    delete: async (event: H3Event) => {
        const archive = (await configService.getParameter(IplayarrParameter.ARCHIVE_ENABLED)) == 'true';
        const { value } = getQuery(event) as ActionQueryString;
        if (value) {
            queueService.cancelItem(value, archive);
            return { status: true } as TrueFalseResponse;
        }
        return { status: false } as TrueFalseResponse;
    },

    // Pauses (or resumes) the one download named in `value`, or several separated by commas
    pause: async (event: H3Event) => ({ status: changeItems(event, queueService.pauseItem) } as TrueFalseResponse),
    resume: async (event: H3Event) => ({ status: changeItems(event, queueService.resumeItem) } as TrueFalseResponse),

    _default: async () => {
        // VOD downloads started from the web UI are not Sonarr/Radarr grabs, so only grabs made by them are shown
        const queue: QueueEntry[] = queueService.getQueue().filter(({ vod }) => !vod || vod.arr);
        const downloadQueue: QueueEntry[] = queue.filter(({ status }) => status == QueueEntryStatus.DOWNLOADING);
        const iplayerComplete = (await historyService.getHistory()).filter(({ vod }) => !vod || vod.arr);

        const totalMb = queue.reduce((acc, slot) => acc + (slot.details?.size || 0), 0);
        const totalMbLeft = queue.reduce((acc, slot) => acc + (slot.details?.sizeLeft || 0), 0);
        const totalSpeedKbs = downloadQueue.reduce((acc, slot) => acc + (slot.details?.speed || 0), 0);

        const queueResponse: SabNZBDQueueResponse = {
            ...queueSkeleton,
            status: queueService.isPaused() ? QueueStatus.PAUSED : downloadQueue.length > 0 ? QueueStatus.DOWNLOADING : QueueStatus.IDLE,
            paused: queueService.isPaused(),
            paused_all: queueService.isPaused(),
            noofslots_total: queue.length,
            noofslots: queue.length,
            finish: iplayerComplete.length,
            speed: formatSabnzbdSpeedKbps(totalSpeedKbs),
            size: formatBytes(totalMb * 1024 * 1024),
            sizeleft: formatBytes(totalMbLeft * 1024 * 1024),
            kbpersec: totalSpeedKbs.toFixed(2),
            slots: queue.map(convertEntries),
        } as SabNZBDQueueResponse;
        return { queue: queueResponse };
    },
};

function changeItems(event: H3Event, change: (pid: string) => boolean): boolean {
    const { value } = getQuery(event) as ActionQueryString;
    const pids = (value ?? '').split(',').map((pid) => pid.trim()).filter(Boolean);
    // Every one is tried, whatever happens to the others
    const results = pids.map((pid) => change(pid));
    return results.length > 0 && results.every(Boolean);
}

function convertEntries(slot: QueueEntry, index: number): SabNZBQueueEntry {
    return {
        ...queueEntrySkeleton,
        status: slot.status,
        index,
        mb: slot.details?.size || 0,
        mbleft: slot.details?.sizeLeft || 100,
        filename: slot.nzbName,
        timeleft: slot.details?.eta || '00:00:00',
        percentage: slot.details?.progress ? Math.trunc(slot.details.progress) : 0,
        nzo_id: slot.pid,
        ...(slot.category ? { cat: slot.category } : {}),
    } as SabNZBQueueEntry;
}

export default new AbstractSabNZBDActionEndpoint(actionDirectory).handler;