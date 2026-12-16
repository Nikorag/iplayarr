import request from 'supertest';

import cacheRefresh from '../../server/routes/json-api/cache-refresh.get';
import details from '../../server/routes/json-api/details.get';
import download from '../../server/routes/json-api/download.get';
import nzbTest from '../../server/routes/json-api/nzb/test.post';
import search from '../../server/routes/json-api/search.get';
import { nodeApp } from '../helpers/h3';

// Mock dependencies
jest.mock('../../server/facade/nzbFacade');
jest.mock('../../server/facade/scheduleFacade');
jest.mock('../../server/facade/searchFacade');
jest.mock('../../server/service/iplayerDetailsService');
jest.mock('../../server/service/queueService');
jest.mock('../../server/service/loggingService');
jest.mock('../../server/service/vod/vodArrService');

import nzbFacade from '../../server/facade/nzbFacade';
import scheduleFacade from '../../server/facade/scheduleFacade';
import searchFacade from '../../server/facade/searchFacade';
import iplayerDetailsService from '../../server/service/iplayerDetailsService';
import loggingService from '../../server/service/loggingService';
import queueService from '../../server/service/queueService';
import vodArrService from '../../server/service/vod/vodArrService';
import { ApiError } from '../../server/types/responses/ApiResponse';

const app = nodeApp([
    ['post', '/nzb/test', nzbTest],
    ['get', '/search', search],
    ['get', '/details', details],
    ['get', '/download', download],
    ['get', '/cache-refresh', cacheRefresh],
]);

describe('JsonApiRoute', () => {
    describe('POST /nzb/test', () => {
        it('should return status true on success', async () => {
            (nzbFacade.testConnection as jest.Mock).mockResolvedValue(true);

            const res = await request(app).post('/nzb/test').send({
                NZB_URL: 'http://example.com',
                NZB_API_KEY: 'abc123',
                NZB_TYPE: 'nzbget',
                NZB_USERNAME: 'user',
                NZB_PASSWORD: 'pass'
            });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ status: true });
        });

        it('should return 500 with error on failure', async () => {
            (nzbFacade.testConnection as jest.Mock).mockResolvedValue('Connection failed');

            const res = await request(app).post('/nzb/test').send({
                NZB_URL: 'http://example.com',
                NZB_API_KEY: 'abc123',
                NZB_TYPE: 'nzbget',
                NZB_USERNAME: 'user',
                NZB_PASSWORD: 'pass'
            });

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: ApiError.INTERNAL_ERROR, message: 'Connection failed' });
        });
    });

    describe('GET /search', () => {
        it('should return search results', async () => {
            const mockResults = [{ title: 'Episode 1', pid: 'b012345' }];
            (searchFacade.search as jest.Mock).mockResolvedValue(mockResults);
            (vodArrService.search as jest.Mock).mockResolvedValue([]);

            const res = await request(app).get('/search').query({ q: 'test' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual(mockResults);
        });

        it('should interlace VOD results with the BBC ones by title, and survive a VOD failure', async () => {
            (searchFacade.search as jest.Mock).mockResolvedValue([{ title: 'Dune Special', pid: 'b012345' }]);
            (vodArrService.search as jest.Mock).mockResolvedValue([
                { title: 'Dune', pid: 'vod-b', series: 1, episode: 2 },
                { title: 'Dune', pid: 'vod-a', series: 1, episode: 1 },
            ]);
            const res = await request(app).get('/search').query({ q: 'dune' });
            expect(res.body.map((r: any) => r.pid)).toEqual(['vod-a', 'vod-b', 'b012345']);
            expect(vodArrService.search).toHaveBeenCalledWith(expect.objectContaining({ q: 'dune', explodeSeries: true }));

            (vodArrService.search as jest.Mock).mockRejectedValue(new Error('db down'));
            const failed = await request(app).get('/search').query({ q: 'dune' });
            expect(failed.status).toBe(200);
            expect(failed.body.map((r: any) => r.pid)).toEqual(['b012345']);
        });
    });

    describe('GET /details', () => {
        it('should return episode details', async () => {
            const mockDetails = [{ title: 'Test Show', pid: 'p01abc' }];
            (iplayerDetailsService.details as jest.Mock).mockResolvedValue(mockDetails);

            const res = await request(app).get('/details').query({ pid: 'p01abc' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual(mockDetails[0]);
        });
    });

    describe('GET /download', () => {
        it('should add item to queue and return success', async () => {
            const addToQueueMock = queueService.addToQueue as jest.Mock;
            addToQueueMock.mockImplementation(() => { });

            const res = await request(app)
                .get('/download')
                .query({ pid: 'p01xyz', nzbName: 'show.nzb', type: 'tv' });

            expect(addToQueueMock).toHaveBeenCalledWith('p01xyz', 'show.nzb', 'tv');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ status: true });
        });
    });

    describe('GET /download without type or name', () => {
        const metadata = (categories: any[]) => ({
            programme: { display_title: { title: 'Inception', subtitle: '' }, categories },
        });

        it('detects films from the format category', async () => {
            (iplayerDetailsService.getMetadata as jest.Mock).mockResolvedValue(
                metadata([{ type: 'format', key: 'films' }])
            );

            const res = await request(app).get('/download').query({ pid: 'p01film' });

            expect(queueService.addToQueue).toHaveBeenCalledWith('p01film', 'Inception', 'MOVIE');
            expect(res.status).toBe(200);
        });

        it('defaults to TV otherwise', async () => {
            (iplayerDetailsService.getMetadata as jest.Mock).mockResolvedValue(metadata([]));

            await request(app).get('/download').query({ pid: 'p01show' });

            expect(queueService.addToQueue).toHaveBeenCalledWith('p01show', 'Inception', 'TV');
        });
    });

    describe('GET /cache-refresh', () => {
        it('should trigger cache refresh and return success', async () => {
            const refreshCacheMock = scheduleFacade.refreshCache as jest.Mock;
            refreshCacheMock.mockResolvedValue(undefined);

            const res = await request(app).get('/cache-refresh');

            expect(refreshCacheMock).toHaveBeenCalled();
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ status: true });
        });

        it('still responds and logs the failure when the background refresh fails', async () => {
            const refreshCacheMock = scheduleFacade.refreshCache as jest.Mock;
            refreshCacheMock.mockRejectedValue(new Error('BBC is down'));

            const res = await request(app).get('/cache-refresh');
            await new Promise((resolve) => setImmediate(resolve));

            expect(res.status).toBe(200);
            expect(loggingService.error).toHaveBeenCalledWith(expect.stringContaining('BBC is down'));
        });
    });
});
