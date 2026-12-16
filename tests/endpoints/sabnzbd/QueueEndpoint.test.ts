import handler from '../../../server/endpoints/sabnzbd/QueueEndpoint';
import configService from '../../../server/service/configService';
import historyService from '../../../server/service/historyService';
import queueService from '../../../server/service/queueService';
import { QueueEntryStatus } from '../../../server/types/responses/sabnzbd/QueueResponse';
import { makeEvent } from '../../helpers/h3';


jest.mock('../../../server/service/configService');
jest.mock('../../../server/service/queueService');
jest.mock('../../../server/service/historyService');

describe('AbstractSabNZBDActionEndpoint', () => {
    let req: { query: Record<string, string> };

    beforeEach(() => {
        req = { query: {} };
    });

    describe('delete action', () => {
        it('should cancel item and return status true if value is provided', async () => {
            (configService.getParameter as jest.Mock).mockResolvedValue('true');
            req.query = { value: 'abc123', name: 'delete' };

            const result = await handler(makeEvent({ query: req.query }));

            expect(configService.getParameter).toHaveBeenCalledWith('ARCHIVE_ENABLED');
            expect(queueService.cancelItem).toHaveBeenCalledWith('abc123', true);
            expect(result).toEqual({ status: true });
        });

        it('should return status false if value is not provided', async () => {
            (configService.getParameter as jest.Mock).mockResolvedValue('false');
            req.query = { name: 'delete' };

            const result = await handler(makeEvent({ query: req.query }));

            expect(configService.getParameter).toHaveBeenCalledWith('ARCHIVE_ENABLED');
            expect(queueService.cancelItem).not.toHaveBeenCalled();
            expect(result).toEqual({ status: false });
        });
    });

    describe('pause and resume actions', () => {
        beforeEach(() => {
            (queueService.pauseItem as jest.Mock).mockReturnValue(true);
            (queueService.resumeItem as jest.Mock).mockReturnValue(true);
        });

        it('pauses every id in a comma separated list', async () => {
            const result = await handler(makeEvent({ query: { name: 'pause', value: 'aaa, bbb' } }));
            expect(queueService.pauseItem).toHaveBeenCalledWith('aaa');
            expect(queueService.pauseItem).toHaveBeenCalledWith('bbb');
            expect(result).toEqual({ status: true });
        });

        it('resumes a download', async () => {
            const result = await handler(makeEvent({ query: { name: 'resume', value: 'aaa' } }));
            expect(queueService.resumeItem).toHaveBeenCalledWith('aaa');
            expect(result).toEqual({ status: true });
        });

        it('reports failure with no id, or when any id cannot be changed', async () => {
            expect(await handler(makeEvent({ query: { name: 'pause' } }))).toEqual({ status: false });
            (queueService.pauseItem as jest.Mock).mockImplementation((pid: string) => pid === 'aaa');
            expect(await handler(makeEvent({ query: { name: 'pause', value: 'aaa,bbb' } }))).toEqual({ status: false });
            expect(queueService.pauseItem).toHaveBeenCalledWith('bbb');
        });

        it('shows a paused queue as paused', async () => {
            (queueService.getQueue as jest.Mock).mockReturnValue([]);
            (queueService.isPaused as jest.Mock).mockReturnValue(true);
            (historyService.getHistory as jest.Mock).mockResolvedValue([]);
            const { queue } = await handler(makeEvent({ query: {} }));
            (queueService.isPaused as jest.Mock).mockReturnValue(false);
            expect(queue).toMatchObject({ status: 'Paused', paused: true, paused_all: true });
        });
    });

    describe('_default action', () => {
        it('should return formatted queue response with status DOWNLOADING', async () => {
            const mockQueue = [
                {
                    status: QueueEntryStatus.DOWNLOADING,
                    pid: 'pid1',
                    nzbName: 'example.nzb',
                    details: {
                        size: 500,
                        sizeLeft: 100,
                        eta: '00:05:00',
                        progress: 80.5,
                        speed: 1296.02,
                    },
                },
            ];
            const mockHistory = [{ id: 1 }, { id: 2 }];

            (queueService.getQueue as jest.Mock).mockReturnValue(mockQueue);
            (historyService.getHistory as jest.Mock).mockResolvedValue(mockHistory);

            const result = await handler(makeEvent({ query: req.query }));

            expect(queueService.getQueue).toHaveBeenCalled();
            expect(historyService.getHistory).toHaveBeenCalled();

            expect(result).toEqual({
                'queue': {
                    'speedlimit': 9,
                    'speedlimit_abs': 4718592,
                    'paused': false,
                    'limit': 10,
                    'start': 0,
                    'have_warnings': 0,
                    'pause_int': 0,
                    'left_quota': 0,
                    'version': '3.x.x',
                    'cache_art': 16,
                    'cache_size': '6 MB',
                    'finishaction': null,
                    'paused_all': false,
                    'quota': 0,
                    'have_quota': false,
                    'diskspace1': '100',
                    'diskspacetotal1': '100',
                    'diskspace1_norm': '100 G',
                    'status': 'Downloading',
                    'noofslots_total': 1,
                    'noofslots': 1,
                    'finish': 2,
                    'speed': '1.3 M',
                    'size': '500 MB',
                    'sizeleft': '100 MB',
                    'kbpersec': '1296.02',
                    'slots': [
                        {
                            'password': '',
                            'avg_age': '0d',
                            'script': 'None',
                            'direct_unpack': '10/30',
                            'labels': [],
                            'priority': 'Normal',
                            'cat': 'iplayer',
                            'unpackopts': 3,
                            'status': 'Downloading',
                            'index': 0,
                            'mb': 500,
                            'mbleft': 100,
                            'filename': 'example.nzb',
                            'timeleft': '00:05:00',
                            'percentage': 80,
                            'nzo_id': 'pid1'
                        }
                    ]
                }
            });
        });

        it('reports each slot under the category it was added with, or iplayer', async () => {
            (queueService.getQueue as jest.Mock).mockReturnValue([
                { status: QueueEntryStatus.QUEUED, pid: 'a', nzbName: 'a', category: 'tv' },
                { status: QueueEntryStatus.QUEUED, pid: 'b', nzbName: 'b' },
            ]);
            (historyService.getHistory as jest.Mock).mockResolvedValue([]);

            const result = await handler(makeEvent({ query: req.query }));

            expect(result.queue.slots.map(({ cat }: { cat: string }) => cat)).toEqual(['tv', 'iplayer']);
        });

        it('should return status IDLE if no items are downloading', async () => {
            const mockQueue = [
                {
                    status: QueueEntryStatus.QUEUED,
                    pid: 'pid2',
                    nzbName: 'another.nzb',
                    details: {
                        size: 700,
                        sizeLeft: 700,
                        eta: '01:00:00',
                        progress: 0,
                    },
                },
            ];
            const mockHistory: any[] = [];

            (queueService.getQueue as jest.Mock).mockReturnValue(mockQueue);
            (historyService.getHistory as jest.Mock).mockResolvedValue(mockHistory);

            const result = await handler(makeEvent({ query: req.query }));

            expect(result).toEqual({
                'queue': {
                    'speedlimit': 9,
                    'speedlimit_abs': 4718592,
                    'paused': false,
                    'limit': 10,
                    'start': 0,
                    'have_warnings': 0,
                    'pause_int': 0,
                    'left_quota': 0,
                    'version': '3.x.x',
                    'cache_art': 16,
                    'cache_size': '6 MB',
                    'finishaction': null,
                    'paused_all': false,
                    'quota': 0,
                    'have_quota': false,
                    'diskspace1': '100',
                    'diskspacetotal1': '100',
                    'diskspace1_norm': '100 G',
                    'status': 'Idle',
                    'noofslots_total': 1,
                    'noofslots': 1,
                    'finish': 0,
                    'speed': '0 ',
                    'size': '700 MB',
                    'sizeleft': '700 MB',
                    'kbpersec': '0.00',
                    'slots': [
                        {
                            'password': '',
                            'avg_age': '0d',
                            'script': 'None',
                            'direct_unpack': '10/30',
                            'labels': [],
                            'priority': 'Normal',
                            'cat': 'iplayer',
                            'unpackopts': 3,
                            'status': 'Queued',
                            'index': 0,
                            'mb': 700,
                            'mbleft': 700,
                            'filename': 'another.nzb',
                            'timeleft': '01:00:00',
                            'percentage': 0,
                            'nzo_id': 'pid2'
                        }
                    ]
                }
            });
        });
    });
});
