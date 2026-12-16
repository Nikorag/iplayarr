import fs from 'fs';
import os from 'os';
import path from 'path';

import { downloadSegments, looksLikeHls, parseMediaPlaylist, pickVariant, planHls, segmentFile } from '../../../server/service/vod/hlsDownloader';
import { Fixture, startServer } from '../../helpers/vodServer';

const BASE = 'http://cdn.example.com/show/index.m3u8';
const media = (...extra: string[]) =>
    ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', ...extra, '#EXTINF:9.5,', 'a.ts', '#EXTINF:4.5,', 'sub/b.ts?token=1', '#EXT-X-ENDLIST'].join('\n');

describe('looksLikeHls', () => {
    it('recognises playlists by content type or extension', () => {
        expect(looksLikeHls({ url: 'http://h/x', contentType: 'application/vnd.apple.mpegurl' })).toBe(true);
        expect(looksLikeHls({ url: 'http://h/a/index.M3U8?t=1' })).toBe(true);
        expect(looksLikeHls({ url: 'http://h/a.mp4', contentType: 'video/mp4' })).toBe(false);
    });
});

describe('parseMediaPlaylist', () => {
    it('lists the segments with absolute URLs and the total length', () => {
        const plan = parseMediaPlaylist(media(), BASE)!;
        expect(plan.segments.map((s) => s.url)).toEqual(['http://cdn.example.com/show/a.ts', 'http://cdn.example.com/show/sub/b.ts?token=1']);
        expect(plan.totalSecs).toBe(14);
    });

    it.each([
        ['a live stream', '#EXTM3U\n#EXTINF:4,\na.ts'],
        ['encryption', media('#EXT-X-KEY:METHOD=AES-128,URI="k.key"')],
        ['fragmented MP4', media('#EXT-X-MAP:URI="init.mp4"')],
        ['byte ranges', media('#EXT-X-BYTERANGE:100@0')],
        ['not a playlist', '<html>nope</html>'],
    ])('leaves %s to ffmpeg', (_name, text) => {
        expect(parseMediaPlaylist(text, BASE)).toBeUndefined();
    });

    it('accepts an explicitly unencrypted playlist', () => {
        expect(parseMediaPlaylist(media('#EXT-X-KEY:METHOD=NONE'), BASE)).toBeDefined();
    });

    it('leaves non MPEG-TS segments to ffmpeg', () => {
        expect(parseMediaPlaylist(['#EXTM3U', '#EXTINF:4,', 'a.m4s', '#EXT-X-ENDLIST'].join('\n'), BASE)).toBeUndefined();
    });
});

describe('pickVariant', () => {
    const master = (...extra: string[]) =>
        ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360', 'low/index.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080', 'high/index.m3u8', ...extra].join('\n');

    it('takes the highest bandwidth variant', () => {
        expect(pickVariant(master(), BASE)).toBe('http://cdn.example.com/show/high/index.m3u8');
    });

    it('gives up when audio comes as a separate rendition', () => {
        expect(pickVariant(master('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="audio.m3u8"'), BASE)).toBeUndefined();
    });
});

describe('downloading segments', () => {
    let server: Fixture;
    let dir: string;
    let failing: Set<string>;
    const plan = (count: number) => ({
        segments: Array.from({ length: count }, (_, i) => ({ url: `${server.origin}/s${i}.ts`, durationSecs: 1 })),
        totalSecs: count,
    });
    const options = (extra = {}) => ({ policy: { trustedHosts: ['127.0.0.1'] }, isCancelled: () => false, concurrency: 2, ...extra });

    beforeEach(async () => {
        failing = new Set();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-seg-'));
        server = await startServer((req, res) => {
            const name = new URL(req.url!, 'http://x').pathname.slice(1);
            if (failing.has(name)) {
                res.statusCode = 403;
                return void res.end('no');
            }
            res.end(`data of ${name}`);
        });
    });
    afterEach(() => server.close());

    it('fetches every segment once, in files named by position', async () => {
        const progress: number[] = [];
        expect(await downloadSegments(plan(5), dir, options({ onProgress: ({ done }: { done: number }) => progress.push(done) }))).toBe(true);
        expect(fs.readdirSync(dir).sort()).toEqual([0, 1, 2, 3, 4].map(segmentFile));
        expect(fs.readFileSync(path.join(dir, segmentFile(3)), 'utf-8')).toBe('data of s3.ts');
        expect(progress[progress.length - 1]).toBe(5);
        expect(server.hits).toHaveLength(5);
    });

    it('continues from the segments it already has after a failure', async () => {
        failing.add('s3.ts');
        await expect(downloadSegments(plan(6), dir, options())).rejects.toThrow(/403/);
        const kept = fs.readdirSync(dir).sort();
        expect(kept).not.toContain(segmentFile(3));
        expect(kept.some((name) => name.endsWith('.part'))).toBe(false);
        expect(kept.length).toBeGreaterThanOrEqual(3);

        failing.clear();
        server.hits.length = 0;
        expect(await downloadSegments(plan(6), dir, options())).toBe(true);
        expect(fs.readdirSync(dir).sort()).toEqual([0, 1, 2, 3, 4, 5].map(segmentFile));
        // Only what was missing was fetched
        expect(server.hits).toHaveLength(6 - kept.length);
    });

    it('stops when cancelled', async () => {
        let calls = 0;
        const finished = await downloadSegments(plan(20), dir, options({ concurrency: 1, isCancelled: () => ++calls > 4 }));
        expect(finished).toBe(false);
        expect(fs.readdirSync(dir).length).toBeLessThan(20);
    });

    it('refuses private addresses unless the policy allows them', async () => {
        await expect(planHls(`${server.origin}/x.m3u8`, { policy: {} })).rejects.toThrow();
    });
});
