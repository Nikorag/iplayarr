import request from 'supertest';

import playRoute from '../../server/routes/vod/play/[id].get';
import configService from '../../server/service/configService';
import catalogueService from '../../server/service/vod/catalogueService';
import secretService from '../../server/service/vod/secretService';
import sourceService from '../../server/service/vod/sourceService';
import syncService from '../../server/service/vod/syncService';
import { IplayarrParameter } from '../../server/types/IplayarrParameters';
import { nodeApp } from '../helpers/h3';
import { closeDb, freshDb } from '../helpers/vodDb';
import { Fixture, serveBytes, startServer } from '../helpers/vodServer';

jest.mock('../../server/db/database', () => ({
    getDatabase: () => Promise.resolve(jest.requireActual('../helpers/vodDb').currentDb()),
}));
jest.mock('../../server/service/loggingService');

const MEDIA = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251));
let server: Fixture;
let sourceItemId: string;
let signed: string;
let removed = false;

beforeAll(async () => {
    server = await startServer((req, res) => {
        const url = new URL(req.url!, 'http://x');
        if (url.pathname === '/list.m3u') return void res.end(`#EXTM3U\n#EXTINF:3000 group-title="Movies",Streamed Film (2020)\n${server.origin}/vod/film.mp4?token=bearer\n`);
        if (url.pathname === '/vod/film.mp4') {
            if (removed) {
                res.statusCode = 410;
                return void res.end();
            }
            res.statusCode = 301;
            res.setHeader('Location', '/generated/now.mp4');
            return void res.end();
        }
        if (url.pathname === '/generated/now.mp4') return serveBytes(req, res, MEDIA);
        res.statusCode = 404;
        res.end();
    });
});
afterAll(() => server.close());

beforeEach(async () => {
    freshDb();
    removed = false;
    await configService.setParameter(IplayarrParameter.VOD_ENABLED, 'true');
    await configService.setParameter(IplayarrParameter.VOD_ALLOW_PRIVATE_NETWORKS, 'true');
    const source = await sourceService.create({ name: 'P', type: 'm3u', url: `${server.origin}/list.m3u` });
    await syncService.syncSource(source.id);
    sourceItemId = (await catalogueService.search({})).items[0].preferredSourceItemId!;
    signed = await secretService.sign(`${sourceItemId}:`);
});
afterEach(closeDb);

const app = () => nodeApp([['get', '/vod/play/:id', playRoute], ['head', '/vod/play/:id', playRoute]]);

describe('managed playback endpoint', () => {
    it('rejects a missing or wrong signature without contacting the provider', async () => {
        const before = server.hits.length;
        await request(app()).get(`/vod/play/${sourceItemId}`).expect(401);
        await request(app()).get(`/vod/play/${sourceItemId}?t=${'0'.repeat(40)}`).expect(401);
        expect(server.hits.length).toBe(before);
    });

    it('streams through the provider redirect and answers Range requests with 206', async () => {
        const full = await request(app()).get(`/vod/play/${sourceItemId}?t=${signed}`).buffer(true).parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(full.status).toBe(200);
        expect(Buffer.compare(full.body, MEDIA)).toBe(0);
        expect(full.headers['accept-ranges']).toBe('bytes');
        expect(JSON.stringify(full.headers)).not.toMatch(/bearer|token/);

        const part = await request(app()).get(`/vod/play/${sourceItemId}?t=${signed}`).set('Range', 'bytes=100-199').buffer(true).parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(part.status).toBe(206);
        expect(part.headers['content-range']).toBe(`bytes 100-199/${MEDIA.length}`);
        expect(Buffer.compare(part.body, MEDIA.subarray(100, 200))).toBe(0);
    });

    it('answers HEAD from the resolved metadata', async () => {
        const res = await request(app()).head(`/vod/play/${sourceItemId}?t=${signed}`);
        expect(res.status).toBe(200);
        expect(res.headers['content-length']).toBe(String(MEDIA.length));
        expect(res.headers['content-type']).toBe('video/mp4');
    });

    it('reports an unavailable provider as a gateway problem, and a disabled source as not found', async () => {
        removed = true;
        await request(app()).get(`/vod/play/${sourceItemId}?t=${signed}`).expect(502);
        const [source] = await sourceService.list();
        await sourceService.setEnabled(source.id, false);
        await request(app()).get(`/vod/play/${sourceItemId}?t=${signed}`).expect(404);
    });
});
