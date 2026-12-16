import downloadFacade from '../facade/downloadFacade';
import { DownloadDetails } from '../types/DownloadDetails';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { VideoType } from '../types/IPlayerSearchResult';
import { QueueEntry } from '../types/QueueEntry';
import { QueueEntryStatus } from '../types/responses/sabnzbd/QueueResponse';
import { VodJob } from '../types/vod/VodJob';
import { isValidPid, sanitiseFileName } from '../utils/security';
import configService from './configService';
import historyService from './historyService';
import loggingService from './loggingService';
import socketService from './socketService';
import StatisticsService from './stats/StatisticsService';

let queue: QueueEntry[] = [];

// Queue runs are chained so that only one of them is ever deciding what to start. Without this, a burst of
// grabs each saw the same entry as "queued" and started it again, downloading one episode several times over.
let moving: Promise<void> = Promise.resolve();

// While paused, nothing new is started. Downloads already running carry on to the end. Not kept across restarts, as the
// queue itself isn't either.
let queuePaused = false;

const isActive = ({ status }: QueueEntry) => status == QueueEntryStatus.DOWNLOADING;
const isIdle = ({ status }: QueueEntry) => status == QueueEntryStatus.QUEUED;

async function startQueuedDownloads(): Promise<void> {
    const configuredLimit = parseInt((await configService.getParameter(IplayarrParameter.ACTIVE_LIMIT)) as string);
    const activeLimit = isNaN(configuredLimit) || configuredLimit < 1 ? 1 : configuredLimit;

    loggingService.debug(`moveQueue: activeLimit=${activeLimit}, queued=${queue.length}`);
    while (!queuePaused && queue.filter(isActive).length < activeLimit) {
        const next = queue.find(isIdle);
        if (!next) {
            break;
        }
        // Claimed before anything is awaited, so nothing else can pick the same entry up
        next.status = QueueEntryStatus.DOWNLOADING;
        next.details = { ...next.details, start: new Date() };

        try {
            const downloadProcess = await downloadFacade.download(next.pid);
            // VOD downloads run (and track their own process) in the background, so there may be nothing to keep
            if (downloadProcess) {
                if (queue.includes(next)) {
                    next.process = downloadProcess;
                } else {
                    // Cancelled while the download was starting
                    downloadProcess.kill('SIGKILL');
                }
            }
        } catch (err: any) {
            loggingService.error(next.pid, `Failed to start download for '${next.nzbName}': ${err?.message ?? err}`);
            queue = queue.filter((entry) => entry !== next);
        }
    }
    // Downloads first, then whatever is waiting, each in the order it was added
    queue = [...queue.filter(isActive), ...queue.filter((entry) => !isActive(entry))];
    socketService.emit('queue', queue);
}

const queueService = {
    /** Returns false (and queues nothing) if the pid is not a valid one or is already in the queue. */
    addToQueue: (pid: string, nzbName: string, type: VideoType, appId?: string, category?: string, vod?: VodJob): boolean => {
        if (!isValidPid(pid)) {
            loggingService.error(`Refusing to queue '${nzbName}': '${pid}' is not a valid programme id`);
            return false;
        }
        if (queue.some(({ pid: queued }) => queued == pid)) {
            loggingService.log(pid, `'${nzbName}' is already in the queue, ignoring the duplicate request`);
            return false;
        }
        const queueEntry: QueueEntry = {
            pid,
            status: QueueEntryStatus.QUEUED,
            nzbName: sanitiseFileName(nzbName),
            details: {},
            type,
            appId,
            category,
            ...(vod ? { vod } : {}),
        };
        queue.push(queueEntry);
        queueService.moveQueue();

        StatisticsService.addGrab({
            pid,
            nzbName: queueEntry.nzbName,
            time: new Date().getTime(),
            type,
            appId,
        });
        return true;
    },

    moveQueue: (): Promise<void> => {
        moving = moving
            .then(startQueuedDownloads)
            .catch((err) => loggingService.error(`Failed to process queue: ${err?.message ?? err}`));
        return moving;
    },

    updateQueue: (pid: string, details: Partial<DownloadDetails>) => {
        const entry = queue.find(({ pid: id }) => id == pid);
        if (entry) {
            entry.details = { ...entry.details, ...details };
        }
        socketService.emit('queue', queue);
    },

    isPaused: (): boolean => queuePaused,

    /** Stops new downloads from starting. Ones already running finish. */
    pauseQueue: (): void => {
        queuePaused = true;
        loggingService.log('Queue paused: waiting downloads will not start until it is resumed');
        socketService.emit('queue', queue);
    },

    resumeQueue: (): Promise<void> => {
        queuePaused = false;
        loggingService.log('Queue resumed');
        return queueService.moveQueue();
    },

    /** Holds a download that has not started. Returns false if there is no such download, or it is already running. */
    pauseItem: (pid: string): boolean => {
        const entry = queue.find(({ pid: id }) => id == pid);
        if (!entry || !isIdle(entry)) return false;
        entry.status = QueueEntryStatus.PAUSED;
        socketService.emit('queue', queue);
        return true;
    },

    /** Lets a paused download start when its turn comes. Returns false if there is no such paused download. */
    resumeItem: (pid: string): boolean => {
        const entry = queue.find(({ pid: id }) => id == pid);
        if (!entry || entry.status != QueueEntryStatus.PAUSED) return false;
        entry.status = QueueEntryStatus.QUEUED;
        queueService.moveQueue();
        return true;
    },

    removeFromQueue: (pid: string): void => {
        queue = queue.filter(({ pid: id }) => id != pid);
        queueService.moveQueue();
    },

    cancelItem: (pid: string, archive: boolean = false): void => {
        const queueItem: QueueEntry | undefined = queue.find(({ pid: id }) => id == pid);
        if (queueItem) {
            queueItem.process?.kill('SIGKILL');
            if (archive) {
                Promise.resolve(historyService.addArchive(queueItem)).catch((err) => loggingService.error(pid, `Failed to archive: ${err?.message ?? err}`));
            }
        }
        queueService.removeFromQueue(pid);
    },

    getQueue: (): QueueEntry[] => {
        return queue;
    },

    getFromQueue: (pid: string): QueueEntry | undefined => {
        return queue.find(({ pid: queuePid }) => queuePid == pid);
    },
};

export default queueService;
