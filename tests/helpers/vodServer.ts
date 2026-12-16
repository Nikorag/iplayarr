import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

export interface Fixture {
    origin: string;
    hits: { method: string; url: string; headers: http.IncomingHttpHeaders }[];
    close(): Promise<void>;
}

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, fixture: Fixture) => void | Promise<void>;

export async function startServer(handler: Handler): Promise<Fixture> {
    const fixture: Fixture = { origin: '', hits: [], close: async () => undefined };
    const server = http.createServer((req, res) => {
        fixture.hits.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
        Promise.resolve(handler(req, res, fixture)).catch(() => {
            res.statusCode = 500;
            res.end();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    fixture.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    fixture.close = () => new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
    });
    return fixture;
}

/** Serves bytes with real Range semantics: 206 + Content-Range when asked, Accept-Ranges advertised */
export function serveBytes(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer, contentType = 'video/mp4', ranges = true) {
    const range = ranges ? /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '')) : null;
    res.setHeader('Content-Type', contentType);
    if (ranges) res.setHeader('Accept-Ranges', 'bytes');
    if (range) {
        const start = range[1] === '' ? Math.max(body.length - Number(range[2]), 0) : Number(range[1]);
        const end = range[1] === '' || range[2] === '' ? body.length - 1 : Math.min(Number(range[2]), body.length - 1);
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
        res.setHeader('Content-Length', end - start + 1);
        res.end(req.method === 'HEAD' ? undefined : body.subarray(start, end + 1));
        return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Length', body.length);
    res.end(body);
}

export const ffmpegAvailable = (): boolean => {
    try {
        execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
};

/** A tiny real MP4 (2s of test pattern and tone) generated with ffmpeg */
export function makeSampleMp4(): Buffer {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-sample-')), 'sample.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=duration=2', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', file]);
    return fs.readFileSync(file);
}

/** A tiny real HLS VOD stream (about 4 one second MPEG-TS segments) generated with ffmpeg */
export function makeSampleHls(): { playlist: string; segments: Record<string, Buffer> } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-hls-'));
    execFileSync('ffmpeg', [
        '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc=duration=4:size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=duration=4',
        '-c:v', 'mpeg2video', '-g', '10', '-c:a', 'aac', '-shortest',
        '-f', 'hls', '-hls_time', '1', '-hls_list_size', '0', '-hls_playlist_type', 'vod',
        '-hls_segment_filename', path.join(dir, 'part%d.ts'), path.join(dir, 'index.m3u8'),
    ]);
    const segments: Record<string, Buffer> = {};
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.ts'))) segments[name] = fs.readFileSync(path.join(dir, name));
    return { playlist: fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf-8'), segments };
}

/** A tiny real MP4 with two text subtitle tracks (English, Polish) */
export function makeSampleMp4WithSubtitles(): Buffer {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iplayarr-sample-'));
    const srt = (name: string, text: string) => {
        const file = path.join(dir, name);
        fs.writeFileSync(file, `1\n00:00:00,100 --> 00:00:01,500\n${text}\n\n`);
        return file;
    };
    const english = srt('eng.srt', 'Hello');
    const polish = srt('pol.srt', 'Czesc');
    const file = path.join(dir, 'sample.mp4');
    execFileSync('ffmpeg', [
        '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=duration=2',
        '-i', english, '-i', polish,
        '-map', '0:v', '-map', '1:a', '-map', '2:0', '-map', '3:0',
        '-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'mov_text',
        '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=pol',
        '-shortest', file,
    ]);
    return fs.readFileSync(file);
}
