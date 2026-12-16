import { resolveHttpPlayback } from '../../../server/service/vod/playbackResolver';
import { Fixture, serveBytes, startServer } from '../../helpers/vodServer';

const MEDIA = Buffer.alloc(5000, 7);

/** The provider behaviour that was observed against a real source */
async function observedProvider(): Promise<Fixture> {
    return startServer((req, res) => {
        const url = new URL(req.url!, 'http://x');
        if (url.pathname === '/vod/film.mp4') {
            if (req.method === 'HEAD') {
                res.statusCode = 405;
                res.setHeader('Allow', 'GET, OPTIONS');
                return void res.end();
            }
            if (req.method === 'OPTIONS') return void res.end();
            expect(url.searchParams.get('token')).toBe('bearer-token');
            res.statusCode = 301;
            res.setHeader('Location', '/generated/abc123.mp4');
            return void res.end();
        }
        if (url.pathname === '/generated/abc123.mp4') {
            // The generated URL carries no token
            expect(url.search).toBe('');
            return serveBytes(req, res, MEDIA);
        }
        res.statusCode = 404;
        res.end();
    });
}

describe('resolveHttpPlayback', () => {
    it('handles HEAD 405, the 301 to a token-less generated URL, and 206 range responses', async () => {
        const provider = await observedProvider();
        try {
            const original = `${provider.origin}/vod/film.mp4?token=bearer-token`;
            const resolved = await resolveHttpPlayback(original, { policy: { allowPrivate: true } });
            expect(resolved.url).toBe(`${provider.origin}/generated/abc123.mp4`);
            expect(resolved.temporary).toBe(true);
            // The original URL is what must be kept, never the generated one
            expect(resolved.stableUrl).toBe(original);
            expect(resolved.contentType).toBe('video/mp4');
            expect(resolved.acceptsRanges).toBe(true);
            expect(resolved.contentLength).toBe(MEDIA.length);
            expect(resolved.containerExtension).toBe('mp4');
            expect(provider.hits.map((h) => h.method)).not.toContain('HEAD');
        } finally {
            await provider.close();
        }
    });

    it('reports no range support and no redirect for a plain direct URL', async () => {
        const server = await startServer((req, res) => serveBytes(req, res, MEDIA, 'video/x-matroska', false));
        try {
            const resolved = await resolveHttpPlayback(`${server.origin}/a.mkv`, { policy: { allowPrivate: true } });
            expect(resolved).toMatchObject({ temporary: false, acceptsRanges: false, contentLength: MEDIA.length, containerExtension: 'mkv' });
        } finally {
            await server.close();
        }
    });

    it('explains expired tokens, removed media and web pages served instead of video', async () => {
        const server = await startServer((req, res) => {
            if (req.url === '/expired') res.statusCode = 403;
            else if (req.url === '/gone') res.statusCode = 410;
            else res.setHeader('Content-Type', 'text/html');
            res.end('x');
        });
        try {
            const opts = { policy: { allowPrivate: true } };
            await expect(resolveHttpPlayback(`${server.origin}/expired`, opts)).rejects.toThrow(/expired/);
            await expect(resolveHttpPlayback(`${server.origin}/gone`, opts)).rejects.toThrow(/no longer has/);
            await expect(resolveHttpPlayback(`${server.origin}/page`, opts)).rejects.toThrow(/web page/);
        } finally {
            await server.close();
        }
    });
});
