import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { Parser } from 'xml2js';

import SearchEndpoint from '../../../server/endpoints/newznab/SearchEndpoint';
import AddFileEndpoint from '../../../server/endpoints/sabnzbd/AddFileEndpoint';
import DownloadNZBEndpoint from '../../../server/endpoints/sabnzbd/DownloadNZBEndpoint';
import HistoryEndpoint from '../../../server/endpoints/sabnzbd/HistoryEndpoint';
import QueueEndpoint from '../../../server/endpoints/sabnzbd/QueueEndpoint';
import searchFacade from '../../../server/facade/searchFacade';
import configService from '../../../server/service/configService';
import queueService from '../../../server/service/queueService';
import sourceService from '../../../server/service/vod/sourceService';
import syncService from '../../../server/service/vod/syncService';
import vodArrService from '../../../server/service/vod/vodArrService';
import { IplayarrParameter } from '../../../server/types/IplayarrParameters';
import { nodeApp } from '../../helpers/h3';
import { closeDb, freshDb } from '../../helpers/vodDb';
import { ffmpegAvailable, Fixture, makeSampleMp4, serveBytes, startServer } from '../../helpers/vodServer';

jest.mock('../../../server/db/database', () => ({
    getDatabase: () => Promise.resolve(jest.requireActual('../../helpers/vodDb').currentDb()),
}));
jest.mock('../../../server/service/loggingService');
jest.mock('../../../server/facade/searchFacade');
jest.setTimeout(60000);

const hasFfmpeg = ffmpegAvailable();
let server: Fixture;
let sample: Buffer;
let complete: string;

const app = nodeApp([
    ['get', '/search', SearchEndpoint],
    ['get', '/nzb', DownloadNZBEndpoint],
    ['post', '/addfile', AddFileEndpoint],
    ['get', '/queue', QueueEndpoint],
    ['get', '/history', HistoryEndpoint],
]);

const searchXml = async (params: Record<string, string>) => {
    const res = await request(app).get('/search').query({ apikey: 'k', ...params });
    const parsed = await new Parser().parseStringPromise(res.text);
    const items: any[] = parsed.rss.channel[0].item ?? [];
    return items.map((i) => ({ title: i.title[0], link: i.link[0], category: i.category }));
};

const grab = async (link: string) => {
    const url = new URL(link);
    const nzb = await request(app).get(`/nzb${url.search}`);
    return request(app).post('/addfile').attach('name', Buffer.from(nzb.text), 'x.nzb');
};

const waitIdle = async () => {
    for (let i = 0; i < 300 && queueService.getQueue().length; i++) await new Promise((r) => setTimeout(r, 100));
    expect(queueService.getQueue()).toHaveLength(0);
};

beforeAll(async () => {
    sample = hasFfmpeg ? makeSampleMp4() : Buffer.alloc(1000, 1);
    server = await startServer((req, res) => {
        const url = new URL(req.url!, 'http://x');
        if (url.pathname === '/list.m3u') {
            return void res.end(`#EXTM3U\n#EXTINF:100 group-title="Movies",EN - Dune [4K] (2021)\n${server.origin}/media/dune.mp4?token=t\n#EXTINF:100 group-title="Movies",Dune (1984)\n${server.origin}/media/old.mp4\n`);
        }
        if (url.pathname === '/player_api.php') {
            const action = url.searchParams.get('action');
            const data: Record<string, unknown> = {
                get_vod_categories: [], get_vod_streams: [],
                get_series_categories: [{ category_id: '1', category_name: 'Shows' }],
                get_series: [{ series_id: '9', name: 'Cool Show', category_id: '1' }],
                get_series_info: { info: {}, episodes: { '1': [{ id: '501', episode_num: 1, title: 'Pilot', container_extension: 'mp4', season: 1 }, { id: '502', episode_num: 2, title: 'Two', container_extension: 'mp4', season: 1 }] } },
            };
            return void res.end(JSON.stringify(action ? data[action] : { user_info: { auth: 1 } }));
        }
        if (url.pathname.startsWith('/media/') || url.pathname.startsWith('/series/')) return serveBytes(req, res, sample);
        res.statusCode = 404;
        res.end();
    });
});
afterAll(() => server.close());

beforeEach(async () => {
    freshDb();
    (searchFacade.search as jest.Mock).mockResolvedValue([]);
    complete = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-arr-'));
    await configService.setParameter(IplayarrParameter.COMPLETE_DIR, complete);
    await configService.setParameter(IplayarrParameter.DOWNLOAD_DIR, fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-arrdl-')));
    await configService.setParameter(IplayarrParameter.VOD_ENABLED, 'true');
    await configService.setParameter(IplayarrParameter.VOD_ALLOW_PRIVATE_NETWORKS, 'true');
    // Even with STRM as the global mode, Sonarr/Radarr grabs must produce real media
    await configService.setParameter(IplayarrParameter.VOD_DOWNLOAD_MODE, 'strm');
    const m3u = await sourceService.create({ name: 'List', type: 'm3u', url: `${server.origin}/list.m3u` });
    const xt = await sourceService.create({ name: 'Xt', type: 'xtream', url: server.origin, username: 'u', password: 'p' });
    await syncService.syncSource(m3u.id);
    await syncService.syncSource(xt.id);
});
afterEach(closeDb);

describe('Sonarr/Radarr flow', () => {
    it('Radarr style movie search returns release names with year and quality, filtered by year and category', async () => {
        const found = await searchXml({ t: 'movie', q: 'Dune 2021', cat: '2000,2040' });
        expect(found.map((f) => f.title)).toEqual(['Dune.2021.WEBDL.2160p-VOD']);
        expect(found[0].category).toEqual(['2000', '2040']);
        expect((await searchXml({ t: 'movie', q: 'Dune (1984)' })).map((f) => f.title)).toEqual(['Dune.1984.WEBDL.1080p-VOD']);
        expect(await searchXml({ t: 'movie', q: 'Nothing Like This' })).toEqual([]);
        // RSS style "everything" queries do not dump the catalogue
        expect(await searchXml({ q: '*' })).toEqual([]);
    });

    it('Sonarr style search returns the requested episodes, fetched lazily from the provider', async () => {
        const one = await searchXml({ t: 'tvsearch', q: 'Cool Show', season: '1', ep: '2', cat: '5000,5040' });
        expect(one.map((f) => f.title)).toEqual(['Cool.Show.S01E02.Two.WEBDL.1080p-VOD']);
        const season = await searchXml({ t: 'tvsearch', q: 'Cool Show', season: '1' });
        expect(season).toHaveLength(2);
        expect(await searchXml({ t: 'tvsearch', q: 'Cool Show', season: '3' })).toEqual([]);
        // Not offered to a movie search
        expect(await searchXml({ t: 'movie', q: 'Cool Show' })).toEqual([]);
    });

    it('web search explodes a series into episodes, tagged with their source', async () => {
        const results = await vodArrService.search({ q: 'Cool Show', explodeSeries: true });
        expect(results.map((r) => r.nzbName)).toEqual(['Cool.Show.S01E01.Pilot.WEBDL.1080p-VOD', 'Cool.Show.S01E02.Two.WEBDL.1080p-VOD']);
        expect(results[0]).toMatchObject({ channel: 'Xt', type: 'TV', series: 1, episode: 1 });
        expect(results[0].vodItemId).toBeTruthy();
        const films = await vodArrService.search({ q: 'Dune', explodeSeries: true });
        expect(films.map((r) => r.type)).toEqual(['MOVIE', 'MOVIE']);
    });

    it('is invisible to Sonarr/Radarr and the web search while the feature is off', async () => {
        await configService.setParameter(IplayarrParameter.VOD_ENABLED, 'false');
        expect(await searchXml({ t: 'movie', q: 'Dune 2021' })).toEqual([]);
        expect(await vodArrService.search({ q: 'Cool Show', explodeSeries: true })).toEqual([]);
        expect(await vodArrService.resolvePid('vod-anything')).toBeUndefined();
    });

    it('a VOD search failure never breaks the BBC results', async () => {
        (searchFacade.search as jest.Mock).mockResolvedValue([{ number: 1, title: 'BBC Show', channel: 'BBC One', pid: 'm001abcd', nzbName: 'BBC.Show', type: 'TV', request: { term: 'x', line: '' } }]);
        const found = await searchXml({ t: 'search', q: 'BBC Show' });
        expect(found.map((f) => f.title)).toEqual(['BBC.Show']);
    });

    (hasFfmpeg ? it : it.skip)('grabbing a movie downloads real media flat into the complete directory, and SABnzbd reports it', async () => {
        const [result] = await searchXml({ t: 'movie', q: 'Dune 2021' });
        const added = await grab(result.link);
        expect(added.body).toMatchObject({ status: true });
        const nzoId = added.body.nzo_ids[0];

        const queue = await request(app).get('/queue').query({ mode: 'queue' });
        expect(queue.body.queue.slots.map((s: any) => s.nzo_id)).toContain(nzoId);
        await waitIdle();

        const expected = path.join(complete, 'Dune.2021.WEBDL.2160p-VOD.mp4');
        expect(fs.existsSync(expected)).toBe(true);
        expect(fs.readdirSync(complete)).toEqual(['Dune.2021.WEBDL.2160p-VOD.mp4']);
        const history = await request(app).get('/history').query({ mode: 'history' });
        const slot = history.body.history.slots[0];
        expect(slot).toMatchObject({ nzo_id: nzoId, status: 'Completed', storage: expected, name: 'Dune.2021.WEBDL.2160p-VOD.mp4' });
    });

    (hasFfmpeg ? it : it.skip)('grabbing an episode downloads it, and a missing source reports failure to Sonarr', async () => {
        const [, second] = await searchXml({ t: 'tvsearch', q: 'Cool Show', season: '1' });
        const added = await grab(second.link);
        expect(added.body.status).toBe(true);
        await waitIdle();
        expect(fs.readdirSync(complete)).toEqual(['Cool.Show.S01E02.Two.WEBDL.1080p-VOD.mp4']);

        // The source disappears between search and grab
        const [movie] = await searchXml({ t: 'movie', q: 'Dune 1984' });
        await sourceService.setEnabled((await sourceService.list()).find((s) => s.name === 'List')!.id, false);
        const failed = await grab(movie.link);
        expect(failed.status).toBe(404);
        expect(failed.body.status).toBe(false);
    });

    it('a failed download shows up in the history as failed with the reason', async () => {
        const [result] = await searchXml({ t: 'movie', q: 'Dune 1984' });
        await configService.setParameter(IplayarrParameter.FFMPEG_EXEC, '/not/ffmpeg');
        await grab(result.link);
        await waitIdle();
        const slot = (await request(app).get('/history').query({ mode: 'history' })).body.history.slots[0];
        expect(slot).toMatchObject({ status: 'Failed' });
        expect(slot.fail_message).toMatch(/ffmpeg was not found/);
    });
});
