import { Readable } from 'stream';

import { parseExtinf, parseM3u, streamJsonArray } from '../../../server/utils/streamParsers';
import { cleanTitle, normaliseTitle, parseDuration, parseEpisodeTitle } from '../../../server/utils/vodTitles';

const streamOf = (text: string | Buffer, size = 7) => {
    const buffer = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf-8');
    const chunks: Buffer[] = [];
    for (let i = 0; i < buffer.length; i += size) chunks.push(buffer.subarray(i, i + size));
    return Readable.from(chunks);
};
const collect = async <T>(iterable: AsyncIterable<T>) => {
    const out: T[] = [];
    for await (const item of iterable) out.push(item);
    return out;
};

describe('parseExtinf', () => {
    it('reads quoted attributes whose values contain commas, and the trailing title', () => {
        const parsed = parseExtinf('#EXTINF:-1 tvg-id="a.b" tvg-name="Hello, World" tvg-logo=\'http://x/y.png\' group-title="Movies | HD",The Title, Part 2');
        expect(parsed.duration).toBe(-1);
        expect(parsed.attributes['tvg-name']).toBe('Hello, World');
        expect(parsed.attributes['tvg-logo']).toBe('http://x/y.png');
        expect(parsed.attributes['group-title']).toBe('Movies | HD');
        expect(parsed.title).toBe('The Title, Part 2');
    });

    it('copes with no attributes, bare values and no title', () => {
        expect(parseExtinf('#EXTINF:5400,Plain').title).toBe('Plain');
        expect(parseExtinf('#EXTINF:0 tvg-id=abc group-title=Films').attributes).toEqual({ 'tvg-id': 'abc', 'group-title': 'Films' });
    });
});

describe('parseM3u', () => {
    const playlist = [
        '﻿#EXTM3U x-tvg-url="http://epg"',
        '#EXTINF:5400 tvg-id="" tvg-logo="http://img/1.jpg" group-title="Films",Amélie (2001)',
        'http://host/movie/u%40x/p%2Fw/1.mp4?token=a%20b&x=1',
        '#EXTGRP:Documentary',
        '#EXTINF:-1,日本語のタイトル',
        'https://host/path/2.mkv',
        '',
        'http://host/bare-url-no-extinf.mp4',
        '#EXTINF:-1,Incomplete',
    ];

    it.each([['\n'], ['\r\n'], ['\r']])('handles line ending %j and tiny chunks', async (eol) => {
        const entries = await collect(parseM3u(streamOf(playlist.join(eol), 5)));
        expect(entries.map((e) => e.title)).toEqual(['Amélie (2001)', '日本語のタイトル', 'bare-url-no-extinf']);
        expect(entries[0]).toMatchObject({ duration: 5400, group: 'Films', url: 'http://host/movie/u%40x/p%2Fw/1.mp4?token=a%20b&x=1', tvgLogo: 'http://img/1.jpg' });
        expect(entries[1].group).toBe('Documentary');
    });

    it('does not split a multi-byte character across chunks', async () => {
        const entries = await collect(parseM3u(streamOf('#EXTM3U\n#EXTINF:-1,Zażółć gęślą jaźń\nhttp://h/a.mp4\n', 3)));
        expect(entries[0].title).toBe('Zażółć gęślą jaźń');
    });
});

describe('streamJsonArray', () => {
    const rows = [{ id: 1, name: 'A "quoted" } ] { name' }, { id: 2, name: 'Ünïcode 映画', nested: { a: [1, { b: 2 }] } }, { id: 3 }];

    it('yields each element of an array without needing the whole document, whatever the chunking', async () => {
        for (const size of [1, 3, 11, 1000]) {
            expect(await collect(streamJsonArray(streamOf(JSON.stringify(rows), size)))).toEqual(rows);
        }
    });

    it('accepts an object keyed by id, and a wrapper object', async () => {
        expect(await collect(streamJsonArray(streamOf(JSON.stringify({ a: rows[0], b: rows[1] }))))).toEqual([rows[0], rows[1]]);
        expect(await collect(streamJsonArray(streamOf(JSON.stringify({ streams: rows }))))).toEqual(rows);
    });

    it('rejects html and gives up on oversized responses', async () => {
        await expect(collect(streamJsonArray(streamOf('<html>nope</html>')))).rejects.toThrow('did not answer with JSON');
        await expect(collect(streamJsonArray(streamOf(JSON.stringify(rows)), 10))).rejects.toThrow('larger than');
    });

    it('survives a malformed element', async () => {
        const text = '[{"id":1},{"id":2,"x":nope},{"id":3}]';
        expect((await collect(streamJsonArray(streamOf(text)))).map((r) => r.id)).toEqual([1, 3]);
    });
});

describe('titles', () => {
    it('strips provider decoration and finds the year', () => {
        expect(cleanTitle('EN - The Matrix (1999) [4K]')).toMatchObject({ title: 'The Matrix', year: 1999, norm: 'the matrix' });
        expect(cleanTitle('|UK| Se7en [MULTI-SUB]').title).toBe('Se7en');
    });

    it('does not mangle real titles', () => {
        expect(cleanTitle('Wonder Woman 1984').title).toBe('Wonder Woman 1984');
        expect(cleanTitle('Blade Runner 2049').year).toBeUndefined();
        expect(cleanTitle('Spider-Man: No Way Home').title).toBe('Spider-Man: No Way Home');
    });

    it('normalises accents, case, punctuation and ampersands but keeps other scripts', () => {
        expect(normaliseTitle('Amélie')).toBe(normaliseTitle('AMELIE'));
        expect(normaliseTitle('Don\'t Look Up')).toBe('dont look up');
        expect(normaliseTitle('Fast & Furious')).toBe(normaliseTitle('Fast and Furious'));
        expect(normaliseTitle('千と千尋の神隠し')).toBe('千と千尋の神隠し');
    });

    it('parses episodes and durations', () => {
        expect(parseEpisodeTitle('The Show S02E05 The One')).toEqual({ show: 'The Show', season: 2, episode: 5, episodeTitle: 'The One' });
        expect(parseEpisodeTitle('Another Show 3x07')).toMatchObject({ show: 'Another Show', season: 3, episode: 7 });
        expect(parseEpisodeTitle('Just A Movie')).toBeUndefined();
        expect(parseDuration('01:30:00')).toBe(5400);
        expect(parseDuration('92 min')).toBe(5520);
    });
});
