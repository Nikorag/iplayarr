import downloadFacade from '../../server/facade/downloadFacade';
import configService from '../../server/service/configService';
import historyService from '../../server/service/historyService';
import queueService from '../../server/service/queueService';
import statisticsService from '../../server/service/stats/StatisticsService';
import { VideoType } from '../../server/types/IPlayerSearchResult';
import { QueueEntryStatus } from '../../server/types/responses/sabnzbd/QueueResponse';

jest.mock('../../server/service/stats/StatisticsService');

jest.mock('../../server/service/configService', () => ({
    __esModule: true,
    default: {
        getParameter: jest.fn(),
    },
}));

jest.mock('../../server/facade/downloadFacade', () => ({
    __esModule: true,
    default: {
        download: jest.fn(),
    },
}));

jest.mock('../../server/service/socketService', () => ({
    __esModule: true,
    default: {
        emit: jest.fn(),
    },
}));

jest.mock('../../server/service/historyService', () => ({
    __esModule: true,
    default: {
        addArchive: jest.fn(),
    },
}));

jest.mock('../../server/service/loggingService', () => ({
    __esModule: true,
    default: { log: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const fakeProcess = () => ({ pid: 999, kill: jest.fn() });
const statuses = () => queueService.getQueue().map(({ pid, status }) => [pid, status]);

describe('queueService', () => {
    beforeEach(async () => {
        // Empty the queue and let any run started by a previous test finish
        [...queueService.getQueue()].forEach(({ pid }) => queueService.removeFromQueue(pid));
        await queueService.moveQueue();
        jest.clearAllMocks();
        (configService.getParameter as jest.Mock).mockResolvedValue('1');
        (downloadFacade.download as jest.Mock).mockImplementation(async () => fakeProcess());
    });

    describe('addToQueue', () => {
        it('adds a queue item and starts moveQueue', async () => {
            expect(queueService.addToQueue('123', 'Test NZB', VideoType.TV, 'myApp')).toBe(true);
            await queueService.moveQueue();

            const queue = queueService.getQueue();
            expect(queue.length).toBe(1);
            expect(queue[0]).toMatchObject({
                pid: '123',
                status: QueueEntryStatus.DOWNLOADING,
                nzbName: 'Test NZB',
                type: VideoType.TV,
                appId: 'myApp',
            });

            expect(statisticsService.addGrab).toHaveBeenCalledWith({
                pid: '123',
                nzbName: 'Test NZB',
                time: expect.any(Number),
                type: VideoType.TV,
                appId: 'myApp',
            });
        });

        it('ignores a pid that is already queued', async () => {
            expect(queueService.addToQueue('b00vjgsh', 'Octonauts.S01E12', VideoType.TV)).toBe(true);
            expect(queueService.addToQueue('b00vjgsh', 'Octonauts.S01E12', VideoType.TV)).toBe(false);
            await queueService.moveQueue();

            expect(queueService.getQueue()).toHaveLength(1);
            expect(downloadFacade.download).toHaveBeenCalledTimes(1);
            expect(statisticsService.addGrab).toHaveBeenCalledTimes(1);
        });

        it.each(['../../etc', 'a/b', '..', '-rf', '', 'a b', 'pid;rm'])('refuses the invalid pid %p', async (pid) => {
            expect(queueService.addToQueue(pid, 'Name', VideoType.TV)).toBe(false);
            await queueService.moveQueue();

            expect(queueService.getQueue()).toHaveLength(0);
            expect(downloadFacade.download).not.toHaveBeenCalled();
        });

        it('strips path components from the name the download will be saved under', () => {
            queueService.addToQueue('m001abcd', '../../../etc/cron.d/evil', VideoType.TV);

            const name = queueService.getFromQueue('m001abcd')?.nzbName as string;
            expect(name).not.toMatch(/[\\/]/);
            expect(name).not.toContain('..');
        });
    });

    describe('moveQueue', () => {
        it('starts each download exactly once when many are grabbed in a burst', async () => {
            (configService.getParameter as jest.Mock).mockResolvedValue('3');
            // Starting a download takes a moment, which is when the other requests arrive
            (downloadFacade.download as jest.Mock).mockImplementation(
                () => new Promise((resolve) => setTimeout(() => resolve(fakeProcess()), 5))
            );

            const pids = Array.from({ length: 15 }, (_, i) => `b00vjg${String(i).padStart(2, '0')}`);
            pids.forEach((pid) => queueService.addToQueue(pid, `Octonauts.S01E${pid.slice(-2)}`, VideoType.TV));
            await queueService.moveQueue();

            const started = (downloadFacade.download as jest.Mock).mock.calls.map(([pid]) => pid);
            expect(started).toEqual(pids.slice(0, 3));
            expect(new Set(started).size).toBe(started.length);
            expect(queueService.getQueue()).toHaveLength(15);
            expect(queueService.getQueue().filter(({ status }) => status == QueueEntryStatus.DOWNLOADING)).toHaveLength(3);
        });

        it('never runs more downloads than the active limit, and moves on as they finish', async () => {
            (configService.getParameter as jest.Mock).mockResolvedValue('2');
            ['aaaaaaa1', 'aaaaaaa2', 'aaaaaaa3'].forEach((pid) => queueService.addToQueue(pid, pid, VideoType.TV));
            await queueService.moveQueue();

            expect(statuses()).toEqual([
                ['aaaaaaa1', QueueEntryStatus.DOWNLOADING],
                ['aaaaaaa2', QueueEntryStatus.DOWNLOADING],
                ['aaaaaaa3', QueueEntryStatus.QUEUED],
            ]);

            queueService.removeFromQueue('aaaaaaa1');
            await queueService.moveQueue();

            expect(statuses()).toEqual([
                ['aaaaaaa2', QueueEntryStatus.DOWNLOADING],
                ['aaaaaaa3', QueueEntryStatus.DOWNLOADING],
            ]);
            expect(downloadFacade.download).toHaveBeenCalledTimes(3);
        });

        it('keeps entries that are added while a download is starting', async () => {
            let release: (value: unknown) => void = () => undefined;
            (downloadFacade.download as jest.Mock).mockImplementationOnce(
                () => new Promise((resolve) => (release = resolve))
            );

            queueService.addToQueue('aaaaaaa1', 'First', VideoType.TV);
            await new Promise((r) => setTimeout(r, 5)); // the first download is now starting
            queueService.addToQueue('aaaaaaa2', 'Second', VideoType.TV);
            release(fakeProcess());
            await queueService.moveQueue();

            expect(queueService.getQueue().map(({ pid }) => pid)).toEqual(['aaaaaaa1', 'aaaaaaa2']);
        });

        it('drops an entry whose download cannot be started and carries on with the next', async () => {
            (downloadFacade.download as jest.Mock).mockRejectedValueOnce(new Error('DOWNLOAD_DIR is not set'));

            queueService.addToQueue('aaaaaaa1', 'Broken', VideoType.TV);
            queueService.addToQueue('aaaaaaa2', 'Fine', VideoType.TV);
            await queueService.moveQueue();

            expect(statuses()).toEqual([['aaaaaaa2', QueueEntryStatus.DOWNLOADING]]);
        });

        it('falls back to one download at a time if the limit is not a usable number', async () => {
            (configService.getParameter as jest.Mock).mockResolvedValue('nonsense');
            ['aaaaaaa1', 'aaaaaaa2'].forEach((pid) => queueService.addToQueue(pid, pid, VideoType.TV));
            await queueService.moveQueue();

            expect(downloadFacade.download).toHaveBeenCalledTimes(1);
        });
    });

    describe('updateQueue', () => {
        it('updates a queue item\'s details', () => {
            queueService.addToQueue('456', 'Another NZB', VideoType.MOVIE);
            queueService.updateQueue('456', { progress: 80 });

            const item = queueService.getFromQueue('456');
            expect(item?.details?.progress).toBe(80);
        });
    });

    describe('removeFromQueue', () => {
        it('removes item by pid and triggers moveQueue', () => {
            queueService.addToQueue('789', 'NZB Name', VideoType.MOVIE);
            expect(queueService.getFromQueue('789')).toBeDefined();

            queueService.removeFromQueue('789');
            expect(queueService.getFromQueue('789')).toBeUndefined();
        });
    });

    describe('cancelItem', () => {
        it('kills process and removes item', async () => {
            queueService.addToQueue('killme', 'Kill NZB', VideoType.TV);
            await queueService.moveQueue();
            const process = queueService.getFromQueue('killme')?.process as any;

            queueService.cancelItem('killme');

            expect(process.kill).toHaveBeenCalledWith('SIGKILL');
            expect(queueService.getFromQueue('killme')).toBeUndefined();
        });

        it('kills a download that was cancelled while it was still starting', async () => {
            const process = fakeProcess();
            let release: (value: unknown) => void = () => undefined;
            (downloadFacade.download as jest.Mock).mockImplementationOnce(
                () => new Promise((resolve) => (release = resolve))
            );

            queueService.addToQueue('aaaaaaa1', 'Cancelled early', VideoType.TV);
            await new Promise((r) => setTimeout(r, 5));
            queueService.cancelItem('aaaaaaa1');
            release(process);
            await queueService.moveQueue();

            expect(process.kill).toHaveBeenCalledWith('SIGKILL');
            expect(queueService.getQueue()).toHaveLength(0);
        });

        it('archives the item if requested', () => {
            queueService.addToQueue('archive', 'Archive NZB', VideoType.MOVIE);

            queueService.cancelItem('archive', true);
            expect(historyService.addArchive).toHaveBeenCalledWith(expect.objectContaining({ pid: 'archive' }));
        });
    });

    describe('getQueue and getFromQueue', () => {
        it('gets the full queue and specific item', () => {
            queueService.addToQueue('321', 'QueueItem', VideoType.TV);
            const fullQueue = queueService.getQueue();
            expect(fullQueue.length).toBeGreaterThan(0);
            expect(queueService.getFromQueue('321')).toEqual(expect.objectContaining({ pid: '321' }));
        });
    });
});
