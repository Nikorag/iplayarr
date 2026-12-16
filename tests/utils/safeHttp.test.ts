import {
    classifyAddress,
    HttpStatusError,
    isUnreachableError,
    parseHttpUrl,
    parseProxyUrl,
    redactUrl,
    safeRequest,
    scrubMessage,
    UnsafeUrlError,
} from '../../server/utils/safeHttp';
import { startServer } from '../helpers/vodServer';

describe('address classification', () => {
    it.each([
        ['8.8.8.8', 'public'],
        ['127.0.0.1', 'private'],
        ['10.1.2.3', 'private'],
        ['172.16.0.1', 'private'],
        ['172.32.0.1', 'public'],
        ['192.168.1.1', 'private'],
        ['169.254.169.254', 'blocked'],
        ['0.0.0.0', 'blocked'],
        ['224.0.0.1', 'blocked'],
        ['::1', 'private'],
        ['fe80::1', 'blocked'],
        ['fd12::1', 'private'],
        ['::ffff:169.254.169.254', 'blocked'],
        ['::ffff:7f00:1', 'private'],
        ['2606:4700::1111', 'public'],
    ])('%s is %s', (ip, expected) => expect(classifyAddress(ip)).toBe(expected));
});

describe('parseHttpUrl', () => {
    it.each(['ftp://h/x', 'file:///etc/passwd', 'javascript:alert(1)', 'rtmp://h/x', 'data:text/plain,hi', 'not a url', 'http://'])('rejects %s', (url) => {
        expect(() => parseHttpUrl(url)).toThrow(UnsafeUrlError);
    });

    it('accepts public http(s) and keeps encoded credentials and query strings', () => {
        const url = parseHttpUrl('https://u%40ser:p%2Fw@example.com/a%20b?x=1&y=%C3%A9');
        expect(url.hostname).toBe('example.com');
        expect(url.searchParams.get('y')).toBe('é');
    });

    it('refuses private literals unless the host is trusted or private networks are allowed', () => {
        expect(() => parseHttpUrl('http://192.168.1.5/x')).toThrow(UnsafeUrlError);
        expect(() => parseHttpUrl('http://192.168.1.5/x', { trustedHosts: ['192.168.1.5'] })).not.toThrow();
        expect(() => parseHttpUrl('http://192.168.1.5/x', { allowPrivate: true })).not.toThrow();
    });

    it('never allows link-local/metadata addresses, even when private networks are allowed', () => {
        expect(() => parseHttpUrl('http://169.254.169.254/latest', { allowPrivate: true, trustedHosts: ['169.254.169.254'] })).toThrow(UnsafeUrlError);
    });
});

describe('redaction', () => {
    it('hides credentials in userinfo, query values and Xtream style paths', () => {
        const redacted = redactUrl('http://user:secret@h.example/movie/bob/hunter2/12.mp4?token=abcdef&id=7');
        expect(redacted).not.toMatch(/secret|bob|hunter2|abcdef/);
        expect(redacted).toContain('id=7');
    });

    it('scrubs secrets and URLs out of error messages', () => {
        const message = scrubMessage('connect failed for http://h/get.php?username=bob&password=hunter2 (pw hunter2)', ['hunter2']);
        expect(message).not.toMatch(/hunter2|bob/);
    });
});

describe('safeRequest', () => {
    it('follows redirects it is allowed to and reports them', async () => {
        const server = await startServer((req, res) => {
            if (req.url === '/a') {
                res.statusCode = 301;
                res.setHeader('Location', '/b');
                return void res.end();
            }
            res.end('ok');
        });
        try {
            const response = await safeRequest(`${server.origin}/a`, { policy: { allowPrivate: true } });
            expect(response.status).toBe(200);
            expect(response.redirects).toHaveLength(1);
            response.stream.destroy();
        } finally {
            await server.close();
        }
    });

    it('stops a redirect to a forbidden address, even from a trusted host', async () => {
        const server = await startServer((_req, res) => {
            res.statusCode = 302;
            res.setHeader('Location', 'http://169.254.169.254/latest/meta-data');
            res.end();
        });
        try {
            await expect(safeRequest(`${server.origin}/`, { policy: { allowPrivate: true } })).rejects.toThrow(UnsafeUrlError);
        } finally {
            await server.close();
        }
    });

    it('stops a redirect from a trusted private host to another private host', async () => {
        const server = await startServer((req, res) => {
            res.statusCode = 302;
            // localhost is not the trusted host (127.0.0.1) even though it is the same machine
            res.setHeader('Location', `http://localhost:${req.socket.localPort}/inner`);
            res.end();
        });
        try {
            const host = new URL(server.origin).hostname;
            await expect(safeRequest(`${server.origin}/`, { policy: { trustedHosts: [host] } })).rejects.toThrow(/not allowed/);
        } finally {
            await server.close();
        }
    });

    it('refuses non-http redirect targets and redirect loops', async () => {
        const ftp = await startServer((_req, res) => {
            res.statusCode = 302;
            res.setHeader('Location', 'file:///etc/passwd');
            res.end();
        });
        const loop = await startServer((_req, res) => {
            res.statusCode = 302;
            res.setHeader('Location', '/again');
            res.end();
        });
        try {
            await expect(safeRequest(`${ftp.origin}/`, { policy: { allowPrivate: true } })).rejects.toThrow(/Unsupported protocol/);
            await expect(safeRequest(`${loop.origin}/`, { policy: { allowPrivate: true }, maxRedirects: 3 })).rejects.toThrow(/Too many redirects/);
        } finally {
            await ftp.close();
            await loop.close();
        }
    });

    it('does not send credentials to a different origin after a redirect', async () => {
        const target = await startServer((_req, res) => void res.end('target'));
        const origin = await startServer((_req, res) => {
            res.statusCode = 302;
            res.setHeader('Location', `${target.origin.replace('127.0.0.1', 'localhost')}/x`);
            res.end();
        });
        try {
            const response = await safeRequest(`${origin.origin}/`, { policy: { allowPrivate: true }, headers: { Authorization: 'Basic abc' } });
            response.stream.destroy();
            expect(origin.hits[0].headers.authorization).toBe('Basic abc');
            expect(target.hits[0].headers.authorization).toBeUndefined();
        } finally {
            await origin.close();
            await target.close();
        }
    });

    it('turns userinfo into a Basic header instead of leaving it in the URL', async () => {
        const server = await startServer((_req, res) => void res.end('ok'));
        try {
            const url = server.origin.replace('http://', 'http://us%40er:p%2Fw@');
            const response = await safeRequest(url, { policy: { allowPrivate: true } });
            response.stream.destroy();
            expect(server.hits[0].headers.authorization).toBe(`Basic ${Buffer.from('us@er:p/w').toString('base64')}`);
        } finally {
            await server.close();
        }
    });
});

describe('isUnreachableError', () => {
    it.each(['ECONNREFUSED: connect ECONNREFUSED 10.0.0.1:80', 'ENOTFOUND: getaddrinfo ENOTFOUND provider.example', 'ETIMEDOUT: timeout', 'ECONNABORTED: timeout of 20000ms exceeded', 'EAI_AGAIN: lookup failed'])('treats %p as unreachable', (message) => {
        expect(isUnreachableError(new Error(message))).toBe(true);
    });

    it('treats gateway errors as unreachable but not the provider answering "no"', () => {
        expect(isUnreachableError(new HttpStatusError('bad gateway', 502))).toBe(true);
        expect(isUnreachableError(new HttpStatusError('unavailable', 503))).toBe(true);
        expect(isUnreachableError(new HttpStatusError('rejected', 403))).toBe(false);
        expect(isUnreachableError(new HttpStatusError('gone', 404))).toBe(false);
        expect(isUnreachableError(new HttpStatusError('broken', 500))).toBe(false);
        expect(isUnreachableError(new UnsafeUrlError('refused address'))).toBe(false);
        expect(isUnreachableError(new Error('The provider returned a web page'))).toBe(false);
    });
});

describe('proxy support', () => {
    it('sends plain http requests through the proxy, using the absolute URL', async () => {
        const proxy = await startServer((_req, res) => {
            res.setHeader('Content-Type', 'text/plain');
            res.end('via proxy');
        });
        try {
            const response = await safeRequest('http://provider.example/list.m3u', { policy: { proxy: proxy.origin } });
            expect(response.status).toBe(200);
            expect(proxy.hits).toHaveLength(1);
            expect(proxy.hits[0].url).toBe('http://provider.example/list.m3u');
            response.stream.destroy();
        } finally {
            await proxy.close();
        }
    });

    it('does not use a proxy unless one is configured', async () => {
        const direct = await startServer((_req, res) => { res.end('direct'); });
        try {
            const host = new URL(direct.origin).hostname;
            const response = await safeRequest(`${direct.origin}/x`, { policy: { trustedHosts: [host] } });
            expect(direct.hits[0].url).toBe('/x');
            response.stream.destroy();
        } finally {
            await direct.close();
        }
    });

    it('only accepts http(s) proxy addresses without credentials', () => {
        expect(parseProxyUrl('http://gluetun:8888').hostname).toBe('gluetun');
        expect(() => parseProxyUrl('socks5://gluetun:1080')).toThrow(UnsafeUrlError);
        expect(() => parseProxyUrl('not a url')).toThrow(UnsafeUrlError);
        expect(() => parseProxyUrl('http://user:pass@gluetun:8888')).toThrow(/username or password/);
    });
});
