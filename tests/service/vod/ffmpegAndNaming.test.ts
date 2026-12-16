import path from 'path';

import { buildFfmpegArgs, classifyFfmpegError, parseSubtitleStreams, ProgressTracker, subtitleSuffix } from '../../../server/service/vod/ffmpegRunner';
import { outputContainer, resolveInside, sanitiseSegment, vodNaming } from '../../../server/service/vod/vodNaming';

describe('buildFfmpegArgs', () => {
    const base = { executable: 'ffmpeg', inputUrl: 'https://h/a.mp4?x=1&y=$(rm -rf /)', outputFile: '/tmp/o.mp4', format: 'mp4', subtitles: false };

    it('copies streams, restricts protocols, and passes the URL as one argument (no shell)', () => {
        const args = buildFfmpegArgs(base);
        expect(args[args.indexOf('-c') + 1]).toBe('copy');
        expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('http,https,tcp,tls,crypto');
        expect(args[args.indexOf('-i') + 1]).toBe(base.inputUrl);
        expect(args).not.toContain('-c:v');
        expect(args.join(' ')).not.toMatch(/libx26|-vf|-filter/);
    });

    it('only keeps well formed header names and drops values with line breaks', () => {
        const args = buildFfmpegArgs({ ...base, headers: { Authorization: 'Basic abc', 'Bad Name': 'x', Evil: 'a\r\nX-Injected: 1' } });
        const headers = args[args.indexOf('-headers') + 1];
        expect(headers).toBe('Authorization: Basic abc\r\n');
    });

    it('passes a configured proxy to ffmpeg before the input, and only then', () => {
        const withProxy = buildFfmpegArgs({ ...base, proxy: 'http://gluetun:8888' });
        expect(withProxy[withProxy.indexOf('-http_proxy') + 1]).toBe('http://gluetun:8888');
        expect(withProxy.indexOf('-http_proxy')).toBeLessThan(withProxy.indexOf('-i'));
        expect(buildFfmpegArgs(base)).not.toContain('-http_proxy');
    });

    it('keeps subtitles only for Matroska', () => {
        expect(buildFfmpegArgs({ ...base, subtitles: true })).toContain('0:s?');
        expect(buildFfmpegArgs(base)).not.toContain('0:s?');
    });
});

describe('subtitle streams', () => {
    const description = `
Input #0, matroska,webm, from 'http://x/a.mkv':
  Stream #0:0: Video: h264 (High), yuv420p, 1920x1080
  Stream #0:1(eng): Audio: aac, 48000 Hz, stereo
  Stream #0:2(eng): Subtitle: subrip (default)
  Stream #0:3(eng): Subtitle: subrip (hearing impaired)
  Stream #0:4(pol): Subtitle: subrip (forced)
  Stream #0:5(fre): Subtitle: hdmv_pgs_subtitle
  Stream #0:6[0x4](ger): Subtitle: ass
    Metadata:
      title           : Deutsch SDH
  Stream #0:7: Subtitle: mov_text (tx3g / 0x67337874)
  Stream #0:8(und): Subtitle: webvtt
`;

    it('finds the text subtitle streams, skipping picture based ones', () => {
        const streams = parseSubtitleStreams(description);
        expect(streams.map((s) => [s.index, s.language, s.hearingImpaired, s.forced])).toEqual([
            [2, 'eng', false, false],
            [3, 'eng', true, false],
            [4, 'pol', false, true],
            [6, 'ger', true, false],
            [7, undefined, false, false],
            [8, undefined, false, false],
        ]);
    });

    it('names each file by language, sdh and forced, uniquely', () => {
        const used = new Set<string>();
        const names = parseSubtitleStreams(description).map((stream) => subtitleSuffix(stream, used));
        expect(names).toEqual(['eng', 'eng.sdh', 'pol.forced', 'ger.sdh', 'und', 'und.2']);
    });

    it('adds one SRT output per subtitle stream after the main output', () => {
        const args = buildFfmpegArgs({ executable: 'ffmpeg', inputUrl: 'http://h/a.mp4', outputFile: '/w/o.mp4', format: 'mp4', subtitles: false, subtitleFiles: [{ index: 2, file: '/w/s0.srt' }, { index: 5, file: '/w/s1.srt' }] });
        const tail = args.slice(args.indexOf('/w/o.mp4') + 1);
        expect(tail).toEqual(['-map', '0:2', '-c:s', 'srt', '-f', 'srt', '/w/s0.srt', '-map', '0:5', '-c:s', 'srt', '-f', 'srt', '/w/s1.srt']);
    });
});

describe('ProgressTracker', () => {
    it('reports progress from bytes when the size is known, else from duration', () => {
        const bytes = new ProgressTracker(1000);
        expect(bytes.feed('total_size=250\nout_time_us=1000000\nspeed=1x\nprogress=continue\n')).toMatchObject({ progress: 25 });
        const time = new ProgressTracker(undefined, 100);
        expect(time.feed('total_size=1\nout_time_us=50000000\nprogress=continue\n')).toMatchObject({ progress: 50 });
        expect(time.feed('progress=end\n')).toMatchObject({ progress: 100 });
    });

    it('waits for a complete block and never exceeds 99.9 before the end', () => {
        const t = new ProgressTracker(100);
        expect(t.feed('total_size=500\n')).toBeUndefined();
        expect(t.feed('progress=continue\n')!.progress).toBe(99.9);
    });
});

describe('classifyFfmpegError unreachable sources', () => {
    it.each([
        'Connection to tcp://host:80 failed: Connection refused',
        'Failed to resolve hostname host: Name or service not known',
        'Connection to tcp://host:80 failed: Network is unreachable',
        'Connection to tcp://host:80 failed: Operation timed out',
        'HTTP error 503 Service Unavailable\nServer returned 503 Service Unavailable',
    ])('treats %p as the source being unreachable', (stderr) => {
        const failure = classifyFfmpegError(stderr);
        expect(failure.unreachable).toBe(true);
        expect(failure.authExpired).toBe(false);
    });

    it('does not treat a refusal or a missing file as unreachable', () => {
        expect(classifyFfmpegError('Server returned 403 Forbidden (access denied)').unreachable).toBe(false);
        expect(classifyFfmpegError('Server returned 404 Not Found').unreachable).toBe(false);
        expect(classifyFfmpegError('Invalid data found when processing input').unreachable).toBe(false);
    });
});

describe('classifyFfmpegError', () => {
    it('spots expired credentials, container problems and permanent errors, and scrubs secrets', () => {
        expect(classifyFfmpegError('HTTP error 403 Forbidden').authExpired).toBe(true);
        expect(classifyFfmpegError('Could not find tag for codec pcm_s16le in stream #1, codec not currently supported in container').containerProblem).toBe(true);
        expect(classifyFfmpegError('Server returned 404 Not Found').retryable).toBe(false);
        expect(classifyFfmpegError('Connection reset by peer').retryable).toBe(true);
        expect(classifyFfmpegError('failed http://h/x?token=SECRET and pw hunter2', ['hunter2']).message).not.toMatch(/SECRET|hunter2/);
    });
});

describe('naming and paths', () => {
    it('names films and episodes in the dotted style, into media-server friendly folders', () => {
        expect(vodNaming({ mediaType: 'movie', title: 'The Matrix', year: 1999 })).toEqual({ name: 'The.Matrix.1999', folders: ['Movies', 'The.Matrix.1999'] });
        expect(vodNaming({ mediaType: 'series', title: 'Cool Show', season: 1, episode: 2, episodeTitle: 'The Pilot' })).toEqual({
            name: 'Cool.Show.S01E02.The.Pilot',
            folders: ['TV', 'Cool.Show', 'Season 01'],
        });
    });

    it('keeps international titles and removes anything a filesystem or traversal could misuse', () => {
        expect(sanitiseSegment('千と千尋の神隠し')).toBe('千と千尋の神隠し');
        expect(sanitiseSegment('../../etc/passwd')).not.toMatch(/\.\.|\//);
        expect(sanitiseSegment('a<b>c:d"e|f?g*h')).toBe('a.b.c.d.e.f.g.h');
        expect(sanitiseSegment('..')).toBe('Unknown');
        expect(sanitiseSegment('x'.repeat(500)).length).toBeLessThanOrEqual(120);
    });

    it('refuses to resolve outside the complete directory', () => {
        const root = path.resolve('/data/complete');
        expect(resolveInside(root, ['Movies', '../../evil'], 'x.strm').startsWith(root + path.sep)).toBe(true);
        expect(resolveInside(root, ['Movies'], '../../../etc/passwd')).toBe(path.join(root, 'Movies', 'etc.passwd'));
    });

    it('chooses a container that can hold the copied streams', () => {
        expect(outputContainer('mp4')).toEqual({ extension: 'mp4', format: 'mp4' });
        expect(outputContainer('m4v').extension).toBe('mp4');
        for (const ext of ['mkv', 'ts', 'avi', 'webm', 'm3u8', undefined, 'weird']) expect(outputContainer(ext).extension).toBe('mkv');
    });
});
