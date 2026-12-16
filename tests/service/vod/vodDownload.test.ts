import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';

import { vodRetryPolicy } from '../../../server/facade/vodDownloadFacade';
import configService from '../../../server/service/configService';
import historyService from '../../../server/service/historyService';
import queueService from '../../../server/service/queueService';
import catalogueService from '../../../server/service/vod/catalogueService';
import sourceService from '../../../server/service/vod/sourceService';
import syncService from '../../../server/service/vod/syncService';
import vodDownloadService from '../../../server/service/vod/vodDownloadService';
import { IplayarrParameter } from '../../../server/types/IplayarrParameters';
import { QueueEntryStatus } from '../../../server/types/responses/sabnzbd/QueueResponse';
import { closeDb, freshDb } from '../../helpers/vodDb';
import { ffmpegAvailable, Fixture, makeSampleHls, makeSampleMp4, makeSampleMp4WithSubtitles, serveBytes, startServer } from '../../helpers/vodServer';

jest.mock('../../../server/db/database', () => ({
    getDatabase: () => Promise.resolve(jest.requireActual('../../helpers/vodDb').currentDb()),
}));
jest.mock('../../../server/service/loggingService');
jest.setTimeout(60000);

const hasFfmpeg = ffmpegAvailable();
let server: Fixture;
let sample: Buffer;
let complete: string;
let download: string;
let mode: 'ok' | 'expired-first' = 'ok';
let withSubtitles = false;
let subtitled: Buffer;
let sourceItemId: string;
let generation = 0;
let hls: ReturnType<typeof makeSampleHls>;

const waitForQueueToEmpty = async () => {
    for (let i = 0; i < 300; i++) {
        if (queueService.getQueue().length === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('queue never drained');
};
const walk = (dir: string): string[] =>
    fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : [];

beforeAll(async () => {
    sample = hasFfmpeg ? makeSampleMp4() : Buffer.alloc(1000, 1);
    hls = hasFfmpeg ? makeSampleHls() : { playlist: '', segments: {} };
    subtitled = hasFfmpeg ? makeSampleMp4WithSubtitles() : sample;
    server = await startServer((req, res) => {
        const url = new URL(req.url!, 'http://x');
        if (url.pathname === '/list.m3u') {
            return void res.end(`#EXTM3U\n#EXTINF:2 group-title="Movies",My Film (2020)\n${server.origin}/vod/film.mp4?token=bearer\n`);
        }
        if (url.pathname === '/vod/film.mp4') {
            if (req.method === 'HEAD') {
                res.statusCode = 405;
                return void res.end();
            }
            res.statusCode = 301;
            res.setHeader('Location', `/generated/${++generation}.mp4`);
            return void res.end();
        }
        if (url.pathname === '/hls/index.m3u8') return serveBytes(req, res, Buffer.from(hls.playlist), 'application/vnd.apple.mpegurl');
        if (url.pathname.startsWith('/hls/part')) return serveBytes(req, res, hls.segments[url.pathname.slice(5)], 'video/mp2t');
        if (url.pathname.startsWith('/generated/')) {
            // The first generated URL answers the one byte probe, then "expires" before ffmpeg can use it
            if (mode === 'expired-first' && url.pathname === '/generated/1.mp4' && req.headers.range !== 'bytes=0-0') {
                res.statusCode = 403;
                return void res.end('expired');
            }
            return serveBytes(req, res, withSubtitles ? subtitled : sample);
        }
        res.statusCode = 404;
        res.end();
    });
});
afterAll(() => server.close());

beforeEach(async () => {
    freshDb();
    mode = 'ok';
    withSubtitles = false;
    generation = 0;
    server.hits.length = 0;
    complete = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-complete-'));
    download = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-dl-'));
    await configService.setParameter(IplayarrParameter.COMPLETE_DIR, complete);
    await configService.setParameter(IplayarrParameter.DOWNLOAD_DIR, download);
    await configService.setParameter(IplayarrParameter.VOD_ENABLED, 'true');
    await configService.setParameter(IplayarrParameter.VOD_ALLOW_PRIVATE_NETWORKS, 'true');
    const source = await sourceService.create({ name: 'Playlist', type: 'm3u', url: `${server.origin}/list.m3u` });
    await syncService.syncSource(source.id);
    const [item] = (await catalogueService.search({})).items;
    sourceItemId = item.preferredSourceItemId!;
});
afterEach(async () => {
    await closeDb();
});

describe('STRM mode', () => {
    beforeEach(() => configService.setParameter(IplayarrParameter.VOD_DOWNLOAD_MODE, 'strm'));

    it('writes a .strm pointing at the stable source URL (not the generated redirect) and records history', async () => {
        const queued = await vodDownloadService.enqueue(sourceItemId);
        expect(queued).toMatchObject({ mode: 'strm', name: 'My.Film.2020' });
        await waitForQueueToEmpty();

        const files = walk(complete);
        expect(files).toEqual([path.join(complete, 'Movies', 'My.Film.2020', 'My.Film.2020.strm')]);
        const content = fs.readFileSync(files[0], 'utf-8').trim();
        expect(content).toBe(`${server.origin}/vod/film.mp4?token=bearer`);
        expect(content).not.toContain('/generated/');
        expect(walk(download)).toEqual([]);

        const [entry] = await historyService.getHistory();
        expect(entry).toMatchObject({ status: QueueEntryStatus.COMPLETE, vod: { mode: 'strm', output: path.join('Movies', 'My.Film.2020', 'My.Film.2020.strm') } });
        expect(entry.note).toMatch(/no media was downloaded/i);
    });

    it('is idempotent, replaces an outdated link, and refuses to queue the same item twice at once', async () => {
        await vodDownloadService.enqueue(sourceItemId);
        await expect(vodDownloadService.enqueue(sourceItemId)).rejects.toMatchObject({ status: 409 });
        await waitForQueueToEmpty();
        const file = walk(complete)[0];
        const before = fs.statSync(file).mtimeMs;

        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(fs.statSync(file).mtimeMs).toBe(before);
        expect((await historyService.getHistory()).at(-1)!.note).toMatch(/already exists/);

        fs.writeFileSync(file, 'http://old.example/stale\n');
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(fs.readFileSync(file, 'utf-8')).toContain('/vod/film.mp4?token=bearer');
        expect(walk(complete).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    });

    it('managed mode writes an iPlayarr playback link that carries no provider credentials', async () => {
        await configService.setParameter(IplayarrParameter.VOD_STRM_URL, 'managed');
        await expect(vodDownloadService.enqueue(sourceItemId)).rejects.toThrow(/address that players can reach/);
        await configService.setParameter(IplayarrParameter.VOD_PLAYBACK_BASE_URL, 'http://iplayarr.lan:4404/');
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        const content = fs.readFileSync(walk(complete)[0], 'utf-8').trim();
        expect(content).toMatch(new RegExp(`^http://iplayarr\\.lan:4404/vod/play/${sourceItemId}\\?t=[0-9a-f]{40}$`));
        expect(content).not.toMatch(/bearer|token=bearer/);
    });

    it('fails (and writes nothing) if the provider rejects the item', async () => {
        await sourceService.update((await sourceService.list())[0].id, { url: `${server.origin}/nothing-here.m3u` });
        const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
        await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `${server.origin}/vod/missing.mp4` }) });
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(walk(complete)).toEqual([]);
        expect((await historyService.getHistory())[0]).toMatchObject({ status: QueueEntryStatus.FAILED });
    });
});

(hasFfmpeg ? describe : describe.skip)('FFmpeg mode', () => {
    beforeEach(() => configService.setParameter(IplayarrParameter.VOD_DOWNLOAD_MODE, 'ffmpeg'));

    it('downloads through the redirect with stream copy into the complete directory and cleans up', async () => {
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        const files = walk(complete);
        expect(files).toEqual([path.join(complete, 'Movies', 'My.Film.2020', 'My.Film.2020.mp4')]);
        expect(fs.statSync(files[0]).size).toBeGreaterThan(1000);
        expect(walk(download)).toEqual([]);
        const [entry] = await historyService.getHistory();
        expect(entry.status).toBe(QueueEntryStatus.COMPLETE);
        expect(server.hits.some((h) => h.method === 'GET' && h.url.startsWith('/generated/') && h.headers.range)).toBe(true);
        expect(server.hits.map((h) => h.method)).not.toContain('HEAD');
    });

    describe('plain HLS', () => {
        const useHls = async () => {
            const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
            await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `${server.origin}/hls/index.m3u8` }) });
        };
        const segmentHits = () => server.hits.filter((h) => h.url.startsWith('/hls/part')).map((h) => h.url.slice(5));

        it('downloads segment by segment and joins them into one file', async () => {
            await useHls();
            await vodDownloadService.enqueue(sourceItemId);
            await waitForQueueToEmpty();
            const files = walk(complete);
            expect(files).toEqual([path.join(complete, 'Movies', 'My.Film.2020', 'My.Film.2020.mkv')]);
            expect(fs.statSync(files[0]).size).toBeGreaterThan(1000);
            expect(new Set(segmentHits())).toEqual(new Set(Object.keys(hls.segments)));
            expect(walk(download)).toEqual([]);
            expect((await historyService.getHistory())[0].status).toBe(QueueEntryStatus.COMPLETE);
        });

        it('carries on from segments an earlier run left behind', async () => {
            await useHls();
            const pid = `vod-${sourceItemId}`;
            const names = Object.keys(hls.segments).sort();
            const durations = [...hls.playlist.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => parseFloat(m[1]));
            const left = path.join(download, pid);
            fs.mkdirSync(left, { recursive: true });
            fs.writeFileSync(path.join(left, 'stream.json'), JSON.stringify({ count: names.length, secs: Math.round(durations.reduce((a, b) => a + b, 0)) }));
            fs.writeFileSync(path.join(left, 'seg-000000.ts'), hls.segments[names[0]]);
            fs.writeFileSync(path.join(left, 'seg-000001.ts'), hls.segments[names[1]]);

            await vodDownloadService.enqueue(sourceItemId);
            await waitForQueueToEmpty();
            expect(walk(complete)).toHaveLength(1);
            expect(segmentHits().sort()).toEqual(names.slice(2));
        });

        it('throws away leftovers that belong to a different stream', async () => {
            await useHls();
            const left = path.join(download, `vod-${sourceItemId}`);
            fs.mkdirSync(left, { recursive: true });
            fs.writeFileSync(path.join(left, 'stream.json'), JSON.stringify({ count: 999, secs: 999 }));
            fs.writeFileSync(path.join(left, 'seg-000000.ts'), 'not from this stream');

            await vodDownloadService.enqueue(sourceItemId);
            await waitForQueueToEmpty();
            expect(walk(complete)).toHaveLength(1);
            expect(segmentHits().sort()).toEqual(Object.keys(hls.segments).sort());
        });
    });

    it('saves text subtitles from the source as SRT files beside the video', async () => {
        withSubtitles = true;
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        const dir = path.join(complete, 'Movies', 'My.Film.2020');
        expect(fs.readdirSync(dir).sort()).toEqual(['My.Film.2020.eng.srt', 'My.Film.2020.mp4', 'My.Film.2020.pol.srt']);
        expect(fs.readFileSync(path.join(dir, 'My.Film.2020.pol.srt'), 'utf-8')).toContain('Czesc');
        expect(walk(download)).toEqual([]);
        const [entry] = await historyService.getHistory();
        expect(entry.status).toBe(QueueEntryStatus.COMPLETE);
    });

    it('writes no subtitle files when the source has none', async () => {
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(fs.readdirSync(path.join(complete, 'Movies', 'My.Film.2020'))).toEqual(['My.Film.2020.mp4']);
    });

    it('refuses to overwrite an existing file and leaves nothing partial', async () => {
        const target = path.join(complete, 'Movies', 'My.Film.2020');
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, 'My.Film.2020.mp4'), 'precious');
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(fs.readFileSync(path.join(target, 'My.Film.2020.mp4'), 'utf-8')).toBe('precious');
        expect(walk(complete)).toHaveLength(1);
        expect((await historyService.getHistory())[0]).toMatchObject({ status: QueueEntryStatus.FAILED, failMessage: expect.stringMatching(/already exists/) });
    });

    it('cancelling mid-download kills ffmpeg and leaves no incomplete file anywhere', async () => {
        // A slow provider so there is time to cancel
        const slow = await startServer((req, res) => {
            res.setHeader('Content-Type', 'video/mp4');
            res.setHeader('Accept-Ranges', 'bytes');
            if (req.headers.range === 'bytes=0-0') {
                res.statusCode = 206;
                res.setHeader('Content-Range', 'bytes 0-0/100000000');
                return void res.end(Buffer.from([0]));
            }
            res.setHeader('Content-Length', 100000000);
            res.write(Buffer.alloc(1000));
        });
        try {
            const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
            await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `${slow.origin}/x.mp4` }) });
            const { pid } = await vodDownloadService.enqueue(sourceItemId);
            for (let i = 0; i < 100 && !queueService.getFromQueue(pid)?.process; i++) await new Promise((r) => setTimeout(r, 50));
            expect(queueService.getFromQueue(pid)?.process).toBeDefined();
            queueService.cancelItem(pid);
            await new Promise((r) => setTimeout(r, 1500));
            expect(walk(complete)).toEqual([]);
            expect(walk(download)).toEqual([]);
        } finally {
            await slow.close();
        }
    });

    it('retries with a fresh URL when the provider rejects an expired one', async () => {
        mode = 'expired-first';
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect(walk(complete)).toHaveLength(1);
        expect((await historyService.getHistory())[0].status).toBe(QueueEntryStatus.COMPLETE);
        // It really did go back to the provider for a new generated URL
        expect(server.hits.some((h) => h.url === '/generated/2.mp4' && h.headers.range !== 'bytes=0-0')).toBe(true);
    });

    it('waits for an unreachable source without using up retries, and then downloads', async () => {
        const original = { ...vodRetryPolicy };
        vodRetryPolicy.unreachableDelaysMs = [200];
        // A port nothing is listening on yet
        const reserve = net.createServer();
        await new Promise<void>((resolve) => reserve.listen(0, '127.0.0.1', resolve));
        const port = (reserve.address() as net.AddressInfo).port;
        await new Promise((resolve) => reserve.close(resolve));
        let late: http.Server | undefined;
        try {
            const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
            await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `http://127.0.0.1:${port}/x.mp4` }) });
            const { pid } = await vodDownloadService.enqueue(sourceItemId);

            for (let i = 0; i < 60 && !queueService.getFromQueue(pid)?.note; i++) await new Promise((r) => setTimeout(r, 50));
            expect(queueService.getFromQueue(pid)?.note).toMatch(/can't be reached/);
            const [source] = await sourceService.list();
            expect(source).toMatchObject({ connectionStatus: 'error', lastError: expect.stringMatching(/Unreachable while downloading/) });

            // Stays queued, and well past the point where it would have failed, nothing has been recorded against it
            await new Promise((r) => setTimeout(r, 800));
            expect(queueService.getFromQueue(pid)).toBeDefined();
            expect(await historyService.getHistory()).toEqual([]);

            late = http.createServer((req, res) => serveBytes(req, res, sample));
            await new Promise<void>((resolve) => late!.listen(port, '127.0.0.1', resolve));
            await waitForQueueToEmpty();
            expect(walk(complete)).toHaveLength(1);
            expect((await historyService.getHistory())[0].status).toBe(QueueEntryStatus.COMPLETE);
            expect((await sourceService.list())[0]).toMatchObject({ connectionStatus: 'ok' });
        } finally {
            Object.assign(vodRetryPolicy, original);
            await new Promise((resolve) => (late ? late.close(resolve) : resolve(undefined)));
        }
    });

    it('gives up on an unreachable source after the waiting budget', async () => {
        const original = { ...vodRetryPolicy };
        vodRetryPolicy.unreachableDelaysMs = [100];
        vodRetryPolicy.unreachableBudgetMs = 300;
        const reserve = net.createServer();
        await new Promise<void>((resolve) => reserve.listen(0, '127.0.0.1', resolve));
        const port = (reserve.address() as net.AddressInfo).port;
        await new Promise((resolve) => reserve.close(resolve));
        try {
            const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
            await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `http://127.0.0.1:${port}/x.mp4` }) });
            await vodDownloadService.enqueue(sourceItemId);
            await waitForQueueToEmpty();
            expect((await historyService.getHistory())[0]).toMatchObject({ status: QueueEntryStatus.FAILED, failMessage: expect.stringMatching(/stayed unreachable/) });
            expect(walk(download)).toEqual([]);
        } finally {
            Object.assign(vodRetryPolicy, original);
        }
    });

    it('cancelling while waiting for an unreachable source removes the download', async () => {
        const original = { ...vodRetryPolicy };
        vodRetryPolicy.unreachableDelaysMs = [60000];
        const reserve = net.createServer();
        await new Promise<void>((resolve) => reserve.listen(0, '127.0.0.1', resolve));
        const port = (reserve.address() as net.AddressInfo).port;
        await new Promise((resolve) => reserve.close(resolve));
        try {
            const { db, schema } = jest.requireActual('../../helpers/vodDb').currentDb().orm();
            await db.update(schema.vodSourceItems).set({ locator: JSON.stringify({ url: `http://127.0.0.1:${port}/x.mp4` }) });
            const { pid } = await vodDownloadService.enqueue(sourceItemId);
            for (let i = 0; i < 60 && !queueService.getFromQueue(pid)?.note; i++) await new Promise((r) => setTimeout(r, 50));
            queueService.cancelItem(pid);
            await new Promise((r) => setTimeout(r, 600));
            expect(queueService.getQueue()).toEqual([]);
            expect(walk(download)).toEqual([]);
        } finally {
            Object.assign(vodRetryPolicy, original);
        }
    });

    it('reports a missing ffmpeg clearly', async () => {
        await configService.setParameter(IplayarrParameter.FFMPEG_EXEC, '/definitely/not/ffmpeg');
        await vodDownloadService.enqueue(sourceItemId);
        await waitForQueueToEmpty();
        expect((await historyService.getHistory())[0]).toMatchObject({ status: QueueEntryStatus.FAILED, failMessage: expect.stringMatching(/ffmpeg was not found/) });
        expect(walk(download)).toEqual([]);
    });
});
