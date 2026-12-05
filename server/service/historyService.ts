import { QueuedStorage } from '../types/QueuedStorage';
import { QueueEntry } from '../types/QueueEntry';
import { QueueEntryStatus } from '../types/responses/sabnzbd/QueueResponse';
import socketService from './socketService';
const storage: QueuedStorage = new QueuedStorage();

// Records kept only for the UI (forwarded, cancelled and removed downloads) are never cleared by Sonarr/Radarr,
// so without a limit the history, which is stored and sent to the browser as a whole, would grow forever.
export const MAX_ARCHIVED_ENTRIES = 500;
const ARCHIVED_STATUSES = [QueueEntryStatus.FORWARDED, QueueEntryStatus.CANCELLED, QueueEntryStatus.REMOVED];

const trimArchived = (history: QueueEntry[]): QueueEntry[] => {
    let excess = history.filter(({ status }) => ARCHIVED_STATUSES.includes(status)).length - MAX_ARCHIVED_ENTRIES;
    if (excess <= 0) {
        return history;
    }
    // Oldest first, so drop from the front
    return history.filter(({ status }) => !(ARCHIVED_STATUSES.includes(status) && excess-- > 0));
};

// Every change reads and writes the whole history in one step, so downloads finishing together can't overwrite each other
const change = async (apply: (history: QueueEntry[]) => QueueEntry[]): Promise<QueueEntry[]> => {
    const history = await storage.update<QueueEntry[]>('history', (current) => trimArchived(apply(current ?? [])));
    socketService.emit('history', history);
    return history;
};

const historyService = {
    getHistory: async (): Promise<QueueEntry[]> => {
        return (await storage.getItem('history')) ?? [];
    },

    addHistory: async (item: QueueEntry): Promise<void> => {
        const historyItem: QueueEntry = {
            ...item,
            status: QueueEntryStatus.COMPLETE,
            details: { ...item.details, eta: '', speed: 0, progress: 100 },
            process: undefined,
        };
        await change((history) => [...history, historyItem]);
    },

    addFailure: async (item: QueueEntry, failMessage: string): Promise<void> => {
        const historyItem: QueueEntry = {
            ...item,
            status: QueueEntryStatus.FAILED,
            failMessage,
            details: { ...item.details, eta: '', speed: 0 },
            process: undefined,
        };
        await change((history) => [...history, historyItem]);
    },

    addRelay: async (item: QueueEntry): Promise<void> => {
        await change((history) => [...history, item]);
    },

    addArchive: async (item: QueueEntry, status: QueueEntryStatus = QueueEntryStatus.CANCELLED): Promise<void> => {
        const historyItem: QueueEntry = {
            ...item,
            status,
            details: { ...item.details, eta: '', speed: 0, progress: 100 },
            process: undefined,
        };
        await change((history) => [...history, historyItem]);
    },

    removeHistory: async (pid: string, archive: boolean = false): Promise<void> => {
        let historyItem: QueueEntry | undefined;
        await change((history) => {
            historyItem = history.find(({ pid: historyPid }) => historyPid === pid);
            return history.filter(({ pid: historyPid }) => historyPid !== pid);
        });
        if (historyItem && archive) {
            await historyService.addArchive(historyItem, QueueEntryStatus.REMOVED);
        }
    },
};

export default historyService;
