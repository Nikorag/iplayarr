import configService from '../../../server/service/configService';
import catalogueService from '../../../server/service/vod/catalogueService';
import sourceService, { SourceValidationError } from '../../../server/service/vod/sourceService';
import syncService from '../../../server/service/vod/syncService';
import { IplayarrParameter } from '../../../server/types/IplayarrParameters';
import { closeDb, currentDb, freshDb } from '../../helpers/vodDb';
import { Fixture, startServer } from '../../helpers/vodServer';

jest.mock('../../../server/db/database', () => ({
    getDatabase: () => Promise.resolve(jest.requireActual('../../helpers/vodDb').currentDb()),
}));
jest.mock('../../../server/service/loggingService');

let playlist = '';
let xtream: Record<string, any> = {};
let server: Fixture;

beforeAll(async () => {
    server = await startServer((req, res) => {
        const url = new URL(req.url!, 'http://x');
        if (url.pathname === '/list.m3u') {
            if (url.searchParams.get('bad')) {
                res.statusCode = 500;
                return void res.end('boom');
            }
            res.setHeader('Content-Type', 'audio/x-mpegurl');
            return void res.end(playlist);
        }
        if (url.pathname === '/player_api.php') {
            if (url.searchParams.get('password') !== 'pw') return void res.end(JSON.stringify({ user_info: { auth: 0 } }));
            const action = url.searchParams.get('action') ?? '';
            const payload = action ? xtream[action] : { user_info: { auth: 1, status: 'Active', exp_date: '1893456000', max_connections: '2' }, server_info: {} };
            if (payload === undefined) {
                res.statusCode = 500;
                return void res.end();
            }
            res.setHeader('Content-Type', 'application/json');
            return void res.end(JSON.stringify(payload));
        }
        res.statusCode = 404;
        res.end();
    });
});
afterAll(() => server.close());

beforeEach(async () => {
    freshDb();
    await configService.setParameter(IplayarrParameter.VOD_ENABLED, 'true');
    await configService.setParameter(IplayarrParameter.VOD_ALLOW_PRIVATE_NETWORKS, 'true');
    playlist = '';
    xtream = {};
});
afterEach(closeDb);

const m3u = (...lines: string[]) => ['#EXTM3U', ...lines].join('\n');
const film = (title: string, id: number, group = 'Movies') => `#EXTINF:6000 group-title="${group}" tvg-logo="http://img/${id}.jpg",${title}\nhttp://cdn.example.com/movie/u/p/${id}.mp4?token=t${id}`;

describe('source management', () => {
    it('validates input and never returns secrets', async () => {
        await expect(sourceService.create({ name: '', type: 'm3u', url: 'ftp://x' })).rejects.toBeInstanceOf(SourceValidationError);
        await expect(sourceService.create({ name: 'X', type: 'xtream', url: 'http://h' })).rejects.toMatchObject({ fields: { username: expect.any(String), password: expect.any(String) } });

        const source = await sourceService.create({ name: 'My list', type: 'm3u', url: 'http://h.example/list.m3u?token=SUPERSECRET', username: 'bob', password: 'hunter2' });
        const serialised = JSON.stringify(await sourceService.list());
        expect(serialised).not.toMatch(/SUPERSECRET|hunter2/);
        expect(source).toMatchObject({ hasPassword: true, username: 'bob', enabled: true, connectionStatus: 'unknown' });

        // Credentials are not in the database in the clear either
        const { db, schema } = currentDb().orm();
        const [row] = await db.select().from(schema.mediaSources);
        expect(row.secret).not.toMatch(/SUPERSECRET|hunter2|h\.example/);
    });

    it('validates and stores a per-source proxy', async () => {
        await expect(sourceService.create({ name: 'P', type: 'm3u', url: 'http://h.example/l.m3u', config: { proxy: 'socks5://x:1' } as any })).rejects.toMatchObject({ fields: { proxy: expect.any(String) } });
        await expect(sourceService.create({ name: 'P', type: 'm3u', url: 'http://h.example/l.m3u', config: { proxy: 'http://u:p@x:1' } as any })).rejects.toMatchObject({ fields: { proxy: expect.stringMatching(/username or password/) } });

        const source = await sourceService.create({ name: 'P', type: 'm3u', url: 'http://h.example/l.m3u', config: { proxy: ' http://gluetun:8888 ' } as any });
        expect((await sourceService.load(source.id))!.config.proxy).toBe('http://gluetun:8888');
        await sourceService.update(source.id, { config: { proxy: '' } as any });
        expect((await sourceService.load(source.id))!.config.proxy).toBeUndefined();
    });

    it('keeps the stored password when an edit leaves it blank', async () => {
        const source = await sourceService.create({ name: 'A', type: 'xtream', url: 'http://h:8080/get.php?username=u&password=p', password: undefined });
        expect((await sourceService.load(source.id))!.secret).toMatchObject({ url: 'http://h:8080', username: 'u', password: 'p' });
        await sourceService.update(source.id, { name: 'B', password: '' });
        expect((await sourceService.load(source.id))!.secret.password).toBe('p');
        await sourceService.update(source.id, { password: 'new' });
        expect((await sourceService.load(source.id))!.secret.password).toBe('new');
    });
});

describe('M3U sync and catalogue', () => {
    const addSource = (name = 'M3U one', extra: object = {}) => sourceService.create({ name, type: 'm3u', url: `${server.origin}/list.m3u`, ...extra });

    it('imports VOD, skips live TV, groups episodes into a series, and is safe to repeat', async () => {
        playlist = m3u(
            film('Inception (2010)', 1),
            film('Heat', 2),
            '#EXTINF:-1 tvg-id="bbc1.uk" group-title="Live",BBC One\nhttp://cdn.example.com/live/u/p/9.m3u8',
            '#EXTINF:-1 group-title="Radio",Some radio\nrtmp://cdn.example.com/radio',
            '#EXTINF:2700 group-title="Series",Cool Show S01E01 Pilot\nhttp://cdn.example.com/series/u/p/101.mkv',
            '#EXTINF:2700 group-title="Series",Cool Show S01E02 Second\nhttp://cdn.example.com/series/u/p/102.mkv'
        );
        const source = await addSource();
        const first = await syncService.syncSource(source.id);
        expect(first).toMatchObject({ result: 'success', added: 3, removed: 0 });
        expect(first.warnings.join()).toMatch(/live TV/);

        const listed = (await sourceService.get(source.id))!;
        expect(listed).toMatchObject({ itemCount: 3, lastSyncResult: 'success', connectionStatus: 'ok' });
        expect(listed.lastSyncAt).toBeDefined();

        const search = await catalogueService.search({});
        expect(search.items.map((i) => `${i.title}|${i.mediaType}|${i.year ?? ''}`).sort()).toEqual(['Cool Show|series|', 'Heat|movie|', 'Inception|movie|2010']);

        const series = search.items.find((i) => i.mediaType === 'series')!;
        const episodes = await catalogueService.getEpisodes(series.preferredSourceItemId!);
        expect(episodes.map((e) => `${e.season}x${e.episode}:${e.title}`)).toEqual(['1x1:Pilot', '1x2:Second']);

        const again = await syncService.syncSource(source.id);
        expect(again).toMatchObject({ result: 'success', added: 0, updated: 0, unchanged: 3, removed: 0 });
    });

    it('updates changed metadata and marks items that vanish as unavailable, without deleting them at once', async () => {
        playlist = m3u(film('Heat', 2), film('Ronin', 3));
        const source = await addSource();
        await syncService.syncSource(source.id);

        playlist = m3u('#EXTINF:6000 group-title="Movies" tvg-logo="http://img/new.jpg",Heat\nhttp://cdn.example.com/movie/u/p/2.mp4?token=rotated');
        const run = await syncService.syncSource(source.id);
        expect(run).toMatchObject({ added: 0, unchanged: 0, removed: 1 });
        expect(run.updated).toBe(1);

        const heat = (await catalogueService.search({ q: 'heat' })).items[0];
        expect(heat.posterUrl).toBe('http://img/new.jpg');
        // Ronin is no longer offered: not searchable, but its record is kept for a while
        expect((await catalogueService.search({ q: 'ronin' })).total).toBe(0);
        const content = await catalogueService.listSourceContent(source.id, {});
        expect(content.items.find((i) => i.title === 'Ronin')).toMatchObject({ available: false });
    });

    it('a failed source does not stop others, and records the error without leaking credentials', async () => {
        playlist = m3u(film('Heat', 2));
        const good = await addSource('Good');
        const bad = await sourceService.create({ name: 'Bad', type: 'm3u', url: `${server.origin}/list.m3u?bad=1&token=SECRETTOKEN`, password: 'hunter2' });
        const results = await syncService.syncDueSources('manual');
        expect(results.find((r) => r.sourceId === good.id)!.result).toBe('success');
        const failed = results.find((r) => r.sourceId === bad.id)!;
        expect(failed.result).toBe('failed');
        const stored = (await sourceService.get(bad.id))!;
        expect(stored).toMatchObject({ lastSyncResult: 'failed', connectionStatus: 'error' });
        expect(JSON.stringify(stored)).not.toMatch(/SECRETTOKEN|hunter2/);
        expect((await catalogueService.search({})).total).toBe(1);
    });

    it('a failed re-sync leaves the previously discovered catalogue alone', async () => {
        playlist = m3u(film('Heat', 2));
        const source = await addSource();
        await syncService.syncSource(source.id);
        await sourceService.update(source.id, { url: `${server.origin}/list.m3u?bad=1` });
        expect((await syncService.syncSource(source.id)).result).toBe('failed');
        expect((await catalogueService.search({})).total).toBe(1);
    });
});

describe('duplicates across sources', () => {
    it('merges the same film from two sources but keeps both options, and keeps unrelated or uncertain titles apart', async () => {
        playlist = m3u(film('The Matrix (1999)', 1), film('Dune (2021)', 2), film('Dune (1984)', 3), film('Alien', 4));
        const a = await sourceService.create({ name: 'Playlist', type: 'm3u', url: `${server.origin}/list.m3u` });
        xtream = {
            get_vod_categories: [{ category_id: '5', category_name: 'Action' }],
            get_vod_streams: [
                { stream_id: 10, name: 'EN - The Matrix [4K] (1999)', category_id: '5', container_extension: 'mkv', tmdb: '603', stream_icon: 'http://i/m.jpg' },
                { stream_id: 11, name: 'Dune', category_id: '5', year: '2021' },
                { stream_id: 12, name: 'Alien' }, // no year: uncertain against Alien (no year) from the playlist? both yearless -> merge
            ],
            get_series_categories: [],
            get_series: [],
        };
        const b = await sourceService.create({ name: 'Xtream', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        await syncService.syncSource(a.id);
        await syncService.syncSource(b.id);

        const all = (await catalogueService.search({ sort: 'title' })).items;
        const byTitle = (title: string, year?: number) => all.filter((i) => i.title === title && (year === undefined || i.year === year));
        expect(byTitle('The Matrix')).toHaveLength(1);
        expect(byTitle('The Matrix')[0].sources.map((s) => s.sourceName).sort()).toEqual(['Playlist', 'Xtream']);
        // Two different Dunes stay separate; the 2021 one is merged across sources
        expect(byTitle('Dune')).toHaveLength(2);
        expect(byTitle('Dune', 2021)[0].sources).toHaveLength(2);
        expect(byTitle('Dune', 1984)[0].sources).toHaveLength(1);
        // Both sources only know "Alien" without a year: that is the same title
        expect(byTitle('Alien')[0].sources).toHaveLength(2);
    });

    it('does not merge a yearless title into a dated one, nor titles whose external ids disagree', async () => {
        playlist = m3u(film('Dune', 1), film('Joker (2019)', 2));
        const a = await sourceService.create({ name: 'Playlist', type: 'm3u', url: `${server.origin}/list.m3u` });
        xtream = {
            get_vod_categories: [],
            get_vod_streams: [{ stream_id: 1, name: 'Dune (2021)', tmdb: '438631' }, { stream_id: 2, name: 'Joker', year: '2019', tmdb: '475557' }, { stream_id: 3, name: 'Joker', year: '2019', tmdb: '999' }],
            get_series_categories: [],
            get_series: [],
        };
        const b = await sourceService.create({ name: 'Xtream', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        await syncService.syncSource(a.id);
        await syncService.syncSource(b.id);
        const all = (await catalogueService.search({})).items;
        expect(all.filter((i) => i.title === 'Dune')).toHaveLength(2);
        // Two Jokers with different TMDB ids are different films, though titles and years match
        expect(all.filter((i) => i.title === 'Joker')).toHaveLength(2);
    });

    it('removing a source keeps shared catalogue entries and drops orphans; disabling hides without deleting', async () => {
        playlist = m3u(film('The Matrix (1999)', 1), film('Only Here', 2));
        const a = await sourceService.create({ name: 'Playlist', type: 'm3u', url: `${server.origin}/list.m3u` });
        xtream = { get_vod_categories: [], get_vod_streams: [{ stream_id: 10, name: 'The Matrix', year: '1999' }], get_series_categories: [], get_series: [] };
        const b = await sourceService.create({ name: 'Xtream', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        await syncService.syncSource(a.id);
        await syncService.syncSource(b.id);

        await sourceService.setEnabled(a.id, false);
        const hidden = await catalogueService.search({});
        expect(hidden.items.map((i) => i.title)).toEqual(['The Matrix']);
        expect(hidden.items[0].sources.map((s) => s.sourceName)).toEqual(['Xtream']);
        await expect(syncService.syncSource(a.id)).rejects.toThrow(/disabled/);
        await sourceService.setEnabled(a.id, true);
        expect((await catalogueService.search({})).total).toBe(2);

        expect(await sourceService.remove(a.id)).toBe(true);
        const left = (await catalogueService.search({})).items;
        expect(left.map((i) => i.title)).toEqual(['The Matrix']);
        const { db, schema } = currentDb().orm();
        expect((await db.select().from(schema.vodItems)).map((i: any) => i.title)).toEqual(['The Matrix']);
        expect(await db.select().from(schema.vodSourceItems).then((r: any[]) => r.every((x) => x.sourceId === b.id))).toBe(true);
    });
});

describe('search and filters', () => {
    beforeEach(async () => {
        playlist = m3u(film('Heat (1995)', 1, 'Crime'), film('Ronin (1998)', 2, 'Action'), film('Amélie (2001)', 3, 'Comedy'));
        const a = await sourceService.create({ name: 'Playlist', type: 'm3u', url: `${server.origin}/list.m3u` });
        xtream = {
            get_vod_categories: [{ category_id: '1', category_name: 'Drama' }],
            get_vod_streams: [{ stream_id: 7, name: 'Heat 2', category_id: '1', year: '2026' }],
            get_series_categories: [{ category_id: '2', category_name: 'Shows' }],
            get_series: [{ series_id: 50, name: 'Heated Rivalry', category_id: '2', genre: 'Drama, Sport', releaseDate: '2025-11-28', rating: '8.2' }],
        };
        const b = await sourceService.create({ name: 'Xtream', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        await syncService.syncSource(a.id);
        await syncService.syncSource(b.id);
    });

    it('searches titles, ignoring case and accents, and ranks exact matches first', async () => {
        expect((await catalogueService.search({ q: 'AMELIE' })).items.map((i) => i.title)).toEqual(['Amélie']);
        expect((await catalogueService.search({ q: 'heat' })).items.map((i) => i.title)).toEqual(['Heat', 'Heat 2', 'Heated Rivalry']);
        expect((await catalogueService.search({ q: 'zzz' })).total).toBe(0);
        // % and _ are text, not wildcards
        expect((await catalogueService.search({ q: '%' })).total).toBe(0);
    });

    it('filters by source, source type, category, genre, year and media type, and sorts', async () => {
        const facets = await catalogueService.facets();
        const xtreamId = facets.sources.find((s) => s.name === 'Xtream')!.id;
        expect((await catalogueService.search({ sourceIds: [xtreamId] })).total).toBe(2);
        expect((await catalogueService.search({ sourceTypes: ['m3u'] })).total).toBe(3);
        expect((await catalogueService.search({ categories: ['Crime'] })).items.map((i) => i.title)).toEqual(['Heat']);
        expect((await catalogueService.search({ genres: ['Sport'] })).items.map((i) => i.title)).toEqual(['Heated Rivalry']);
        expect((await catalogueService.search({ yearFrom: 1998, yearTo: 2001 })).items.map((i) => i.title)).toEqual(['Amélie', 'Ronin']);
        expect((await catalogueService.search({ mediaType: 'series' })).total).toBe(1);
        expect((await catalogueService.search({ sort: 'year_desc' })).items[0].title).toBe('Heat 2');
        expect((await catalogueService.search({ sort: 'rating_desc' })).items[0].title).toBe('Heated Rivalry');
        expect(facets.genres).toEqual(expect.arrayContaining(['Drama', 'Sport']));
        expect(facets.categories.map((c) => c.name)).toEqual(expect.arrayContaining(['Crime', 'Drama']));
        const page = await catalogueService.search({ pageSize: 2, page: 2 });
        expect(page).toMatchObject({ total: 5, page: 2 });
        expect(page.items).toHaveLength(2);
    });

    it('reports which source would be used', async () => {
        const heat = (await catalogueService.search({ q: 'heat', sourceTypes: ['m3u'] })).items[0];
        expect(heat.preferredSourceItemId).toBe(heat.sources[0].sourceItemId);
    });
});

describe('Xtream provider', () => {
    it('tests the connection and reports bad credentials', async () => {
        const good = await sourceService.prepare({ name: 'x', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        const { getProvider } = await import('../../../server/service/vod/providers');
        const ok = await getProvider('xtream').testConnection(good);
        expect(ok).toMatchObject({ ok: true, info: { status: 'Active', maxConnections: 2 } });
        expect(JSON.stringify(ok)).not.toContain('pw');
        const bad = await sourceService.prepare({ name: 'x', type: 'xtream', url: server.origin, username: 'u', password: 'wrong' });
        expect(await getProvider('xtream').testConnection(bad)).toMatchObject({ ok: false, message: expect.stringMatching(/username or password/) });
    });

    it('falls back to category-by-category when the full list fails, tolerates odd fields, and fetches details and episodes lazily', async () => {
        xtream = {
            get_vod_categories: { '1': { category_id: 1, category_name: 'Drama' } }, // object instead of array
            get_vod_streams: undefined, // 500 for the whole list
            get_series_categories: [{ category_id: '2', category_name: 'Shows' }],
            get_series: [{ series_id: '9', name: 'Show X', category_id: '2' }, { name: 'no id' }, 'garbage'],
            get_vod_info: { info: { plot: 'A plot', genre: 'Drama / Crime', duration_secs: 6000 } },
            get_series_info: { info: { plot: 'Show plot' }, episodes: { '1': [{ id: '501', episode_num: '1', title: 'Pilot', container_extension: 'mp4', season: 1, info: { duration_secs: 1500 } }], '2': [{ id: '502', episode_num: 1, title: 'Back' }] } },
        };
        const source = await sourceService.create({ name: 'Odd', type: 'xtream', url: server.origin, username: 'u', password: 'pw' });
        const run = await syncService.syncSource(source.id);
        expect(run.result).toBe('partial'); // movies could not be read, series could
        expect((await catalogueService.search({})).items.map((i) => i.title)).toEqual(['Show X']);

        const series = (await catalogueService.search({})).items[0];
        const episodes = await catalogueService.getEpisodes(series.preferredSourceItemId!);
        expect(episodes.map((e) => `${e.season}x${e.episode}`)).toEqual(['1x1', '2x1']);
        expect((await catalogueService.getItem(series.id))!.description).toBe('Show plot');

        const target = await catalogueService.getPlayTarget(series.preferredSourceItemId!, episodes[0].id);
        const { getProvider } = await import('../../../server/service/vod/providers');
        expect(getProvider('xtream').buildPlaybackUrl(target!.source, target!.target)).toBe(`${server.origin}/series/u/pw/501.mp4`);
    });
});
