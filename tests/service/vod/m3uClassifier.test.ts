import { classifyM3uEntry } from '../../../server/service/vod/m3uClassifier';

const entry = (over: Partial<Parameters<typeof classifyM3uEntry>[0]>) => ({ title: 'X', url: 'http://h/x', ...over });

describe('classifyM3uEntry', () => {
    it('recognises Xtream style paths', () => {
        expect(classifyM3uEntry(entry({ url: 'http://h/movie/u/p/1.mp4' })).kind).toBe('movie');
        expect(classifyM3uEntry(entry({ url: 'http://h/series/u/p/1.mkv', title: 'Show S01E01' })).kind).toBe('episode');
        expect(classifyM3uEntry(entry({ url: 'http://h/live/u/p/1.ts' })).kind).toBe('live');
    });

    it('does not treat every .mp4 as VOD', () => {
        // A looping channel served as a file, in a live group, with no duration
        expect(classifyM3uEntry(entry({ url: 'http://h/loop.mp4', group: 'Live News', duration: -1, tvgId: 'bbc.news.uk' })).kind).not.toBe('movie');
    });

    it('does not treat every extensionless URL as live', () => {
        const result = classifyM3uEntry(entry({ url: 'http://h/play?id=7&token=t', group: 'Movies', duration: 6000, title: 'Heat (1995)' }));
        expect(result.kind).toBe('movie');
    });

    it('calls the unclear ones ambiguous and explains why', () => {
        const result = classifyM3uEntry(entry({ url: 'http://h/stream/123', duration: -1 }));
        expect(result.kind).toBe('ambiguous');
        expect(result.reasons.length).toBeGreaterThan(0);
    });

    it('treats a plain live channel as live', () => {
        expect(classifyM3uEntry(entry({ url: 'http://h/ch1.m3u8', group: 'Sports', duration: -1, tvgId: 'espn.us' })).kind).toBe('live');
    });
});
