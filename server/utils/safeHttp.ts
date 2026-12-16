import axios from 'axios';
import dns from 'dns';
import http from 'http';
import { HttpProxyAgent } from 'http-proxy-agent';
import https from 'https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import net from 'net';
import { Readable } from 'stream';

/**
 * Everything iPlayarr fetches on behalf of a VOD source (playlists, provider APIs, media URLs) goes through here.
 * Playlist entries and provider responses are untrusted, so a URL is only followed if it is http(s) and does not
 * lead to an address that a remote provider has no business pointing us at.
 */

export class UnsafeUrlError extends Error {}
export class HttpStatusError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly retryAfterMs?: number
    ) {
        super(message);
    }
}

export interface UrlPolicy {
    /** Hostnames the administrator configured themselves. They may live on a private network. */
    trustedHosts?: string[];
    /** Allow every private (RFC1918/loopback/ULA) address. Link-local, metadata and reserved ranges stay blocked. */
    allowPrivate?: boolean;
    /** Route requests through this http(s) proxy (e.g. a VPN exit for a region-locked provider) */
    proxy?: string;
}

export type AddressClass = 'public' | 'private' | 'blocked';

const ipv4Parts = (ip: string): number[] => ip.split('.').map(Number);

export function classifyIPv4(ip: string): AddressClass {
    const [a, b] = ipv4Parts(ip);
    if (a === 0 || a >= 224) return 'blocked'; // "this" network, multicast, reserved, broadcast
    if (a === 169 && b === 254) return 'blocked'; // link-local, including cloud metadata (169.254.169.254)
    if (a === 127 || a === 10) return 'private';
    if (a === 172 && b >= 16 && b <= 31) return 'private';
    if (a === 192 && b === 168) return 'private';
    if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT
    if (a === 192 && b === 0 && ipv4Parts(ip)[2] === 0) return 'private'; // IETF protocol assignments
    return 'public';
}

export function classifyIPv6(ip: string): AddressClass {
    const lower = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return classifyIPv4(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (mappedHex) {
        const hi = parseInt(mappedHex[1], 16);
        const lo = parseInt(mappedHex[2], 16);
        return classifyIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (lower === '::' || lower === '::1') return lower === '::' ? 'blocked' : 'private';
    if (/^fe[89ab]/.test(lower)) return 'blocked'; // link-local fe80::/10
    if (/^f[cd]/.test(lower)) return lower.startsWith('fd00:ec2') ? 'blocked' : 'private'; // ULA (and AWS IPv6 metadata)
    if (/^ff/.test(lower)) return 'blocked'; // multicast
    return 'public';
}

export function classifyAddress(ip: string): AddressClass {
    const family = net.isIP(ip.replace(/^\[|\]$/g, ''));
    if (family === 4) return classifyIPv4(ip);
    if (family === 6) return classifyIPv6(ip);
    return 'blocked';
}

const permitted = (cls: AddressClass, hostname: string, policy: UrlPolicy): boolean =>
    cls === 'public' ||
    (cls === 'private' && (policy.allowPrivate === true || (policy.trustedHosts ?? []).includes(hostname.toLowerCase())));

/** Parses a URL and rejects anything that is not plain http(s) or that is an unacceptable literal IP. */
export function parseHttpUrl(raw: string, policy: UrlPolicy = {}): URL {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw new UnsafeUrlError('The URL is not valid');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new UnsafeUrlError(`Unsupported protocol '${url.protocol.replace(':', '')}': only http and https are allowed`);
    }
    if (!url.hostname) {
        throw new UnsafeUrlError('The URL has no host');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !permitted(classifyAddress(host), url.hostname, policy)) {
        throw new UnsafeUrlError('The URL points to an address that iPlayarr is not allowed to contact');
    }
    return url;
}

/** DNS lookup that refuses to hand out addresses the policy forbids, which also defeats DNS rebinding */
export function guardedLookup(policy: UrlPolicy): net.LookupFunction {
    return (hostname, options, callback) => {
        dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
            if (error) return (callback as any)(error);
            const allowed = (addresses as dns.LookupAddress[]).filter(({ address }) =>
                permitted(classifyAddress(address), hostname, policy)
            );
            if (allowed.length === 0) {
                return (callback as any)(new UnsafeUrlError(`'${hostname}' resolves to an address iPlayarr is not allowed to contact`));
            }
            if (options.all) return (callback as any)(null, allowed);
            return (callback as any)(null, allowed[0].address, allowed[0].family);
        });
    };
}

/**
 * Checks a proxy address typed in by the administrator. Credentials are refused because source settings are shown in
 * the browser: a proxy that needs a login should be reached through its own network instead.
 */
export function parseProxyUrl(raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw new UnsafeUrlError('The proxy address is not valid');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new UnsafeUrlError('The proxy must be an http:// or https:// address');
    }
    if (!url.hostname) throw new UnsafeUrlError('The proxy address has no host');
    if (url.username || url.password) throw new UnsafeUrlError('Proxy addresses with a username or password are not supported');
    return url;
}

export const agentsFor = (policy: UrlPolicy) => {
    if (policy.proxy) {
        // The proxy resolves the destination itself, so only its own address is looked up here (it is the
        // administrator's own choice, like a trusted host)
        const proxy = parseProxyUrl(policy.proxy).toString();
        return { httpAgent: new HttpProxyAgent(proxy), httpsAgent: new HttpsProxyAgent(proxy) };
    }
    return {
        httpAgent: new http.Agent({ lookup: guardedLookup(policy), keepAlive: false }),
        httpsAgent: new https.Agent({ lookup: guardedLookup(policy), keepAlive: false }),
    };
};

const SENSITIVE_PARAM = /^(token|access_token|auth|key|apikey|api_key|password|pass|pwd|secret|sig|signature|bearer|username|user)$/i;

/** A URL that is safe to log or show: no userinfo, and every query value hidden */
export function redactUrl(raw: string): string {
    try {
        const url = new URL(raw);
        url.username = '';
        url.password = '';
        const keys = [...new Set(url.searchParams.keys())];
        for (const key of keys) {
            url.searchParams.set(key, SENSITIVE_PARAM.test(key) || url.searchParams.get(key)!.length > 24 ? '***' : url.searchParams.get(key)!);
        }
        // Xtream style credentials live in the path: /movie/<user>/<pass>/<id>.mp4
        url.pathname = url.pathname.replace(/^\/(movie|series|live)\/[^/]+\/[^/]+\//, '/$1/***/***/');
        return url.toString();
    } catch {
        return '[invalid url]';
    }
}

/** Removes known secrets, and anything that looks like a URL with a query string, from an error message */
export function scrubMessage(message: string, secrets: (string | undefined)[] = []): string {
    let result = String(message ?? '');
    for (const secret of secrets) {
        if (secret && secret.length >= 3) {
            result = result.split(secret).join('***');
            result = result.split(encodeURIComponent(secret)).join('***');
        }
    }
    return result.replace(/https?:\/\/[^\s'")]+/gi, (match) => redactUrl(match));
}

export interface SafeRequestOptions {
    policy?: UrlPolicy;
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxRedirects?: number;
    signal?: AbortSignal;
    method?: 'GET' | 'OPTIONS';
}

export interface SafeResponse {
    status: number;
    headers: Record<string, string>;
    stream: Readable;
    /** The URL that actually answered, after any redirects */
    url: string;
    redirects: string[];
}

const basicAuth = (url: URL): string | undefined => {
    if (!url.username && !url.password) return undefined;
    const user = decodeURIComponent(url.username);
    const pass = decodeURIComponent(url.password);
    return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
};

const flatten = (headers: Record<string, any>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers ?? {})) {
        out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    return out;
};

const parseRetryAfter = (value?: string): number | undefined => {
    if (!value) return undefined;
    const seconds = Number(value);
    if (!isNaN(seconds)) return Math.min(seconds * 1000, 60000);
    const date = Date.parse(value);
    return isNaN(date) ? undefined : Math.min(Math.max(date - Date.now(), 0), 60000);
};

/**
 * GET (never HEAD: plenty of providers answer 405) that follows redirects by hand, validating every hop against
 * the policy. Credentials in the URL, or in the Authorization header, are dropped when a redirect changes origin.
 * The caller owns the returned stream and must consume or destroy it.
 */
export async function safeRequest(rawUrl: string, options: SafeRequestOptions = {}): Promise<SafeResponse> {
    const policy = options.policy ?? {};
    const maxRedirects = options.maxRedirects ?? 5;
    const redirects: string[] = [];
    let current = parseHttpUrl(rawUrl, policy);
    const startOrigin = current.origin;
    let headers = { ...(options.headers ?? {}) };
    const userinfoAuth = basicAuth(current);
    if (userinfoAuth && !headers.Authorization) headers.Authorization = userinfoAuth;
    current.username = '';
    current.password = '';

    for (let hop = 0; ; hop++) {
        const { httpAgent, httpsAgent } = agentsFor(policy);
        let response;
        try {
            response = await axios.request({
                url: current.toString(),
                method: options.method ?? 'GET',
                headers: { 'User-Agent': 'iPlayarr', Accept: '*/*', ...headers },
                responseType: 'stream',
                maxRedirects: 0,
                validateStatus: () => true,
                timeout: options.timeoutMs ?? 30000,
                signal: options.signal,
                httpAgent,
                httpsAgent,
                decompress: true,
            });
        } catch (error: any) {
            if (error instanceof UnsafeUrlError || error?.cause instanceof UnsafeUrlError) {
                throw error instanceof UnsafeUrlError ? error : error.cause;
            }
            // Axios messages and stacks embed the request URL, which may carry credentials
            throw new Error(scrubMessage(error?.code ? `${error.code}: ${error.message}` : (error?.message ?? 'Request failed')));
        }
        const stream: Readable = response.data;
        const responseHeaders = flatten(response.headers as any);

        if (response.status >= 300 && response.status < 400 && responseHeaders.location) {
            stream.destroy();
            if (hop >= maxRedirects) {
                throw new UnsafeUrlError(`Too many redirects (more than ${maxRedirects})`);
            }
            let next: URL;
            try {
                next = new URL(responseHeaders.location, current);
            } catch {
                throw new UnsafeUrlError('The provider redirected to an invalid URL');
            }
            next = parseHttpUrl(next.toString(), policy);
            redirects.push(next.toString());
            if (next.origin !== startOrigin || next.origin !== current.origin) {
                headers = Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'authorization'));
            }
            next.username = '';
            next.password = '';
            current = next;
            continue;
        }
        return { status: response.status, headers: responseHeaders, stream, url: current.toString(), redirects };
    }
}

/** Reads at most `maxBytes` of a stream as text, destroying it if the provider sends more */
export async function readText(stream: Readable, maxBytes: number, idleMs = 30000): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    return new Promise((resolve, reject) => {
        let timer = setTimeout(() => fail(new Error('The provider stopped sending data')), idleMs);
        const fail = (error: Error) => {
            clearTimeout(timer);
            stream.destroy();
            reject(error);
        };
        stream.on('data', (chunk: Buffer) => {
            clearTimeout(timer);
            timer = setTimeout(() => fail(new Error('The provider stopped sending data')), idleMs);
            size += chunk.length;
            if (size > maxBytes) return fail(new Error('The response was larger than iPlayarr is willing to read'));
            chunks.push(chunk);
        });
        stream.on('end', () => {
            clearTimeout(timer);
            resolve(Buffer.concat(chunks).toString('utf-8'));
        });
        stream.on('error', fail);
    });
}

export async function fetchText(url: string, options: SafeRequestOptions & { maxBytes?: number } = {}): Promise<string> {
    const response = await safeRequest(url, options);
    if (response.status < 200 || response.status >= 300) {
        response.stream.destroy();
        throw new HttpStatusError(`The provider answered HTTP ${response.status}`, response.status, parseRetryAfter(response.headers['retry-after']));
    }
    return readText(response.stream, options.maxBytes ?? 8 * 1024 * 1024);
}

const NETWORK_ERROR_CODES = /^(ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE)\b/;

/**
 * True when the provider could not be reached at all (network down, DNS failing, connection refused or timed out, or
 * a gateway error), as opposed to it answering and refusing. Such a failure says nothing about the item itself and
 * usually clears by itself, e.g. when a VPN reconnects.
 */
export function isUnreachableError(error: unknown): boolean {
    if (error instanceof UnsafeUrlError) return false;
    if (error instanceof HttpStatusError) return error.status >= 502 && error.status <= 504;
    return NETWORK_ERROR_CODES.test((error as Error)?.message ?? '');
}

/** Runs `operation`, retrying transient failures (network errors, 5xx, 429) with exponential backoff */
export async function withRetry<T>(
    operation: () => Promise<T>,
    { attempts = 3, baseDelayMs = 1000, signal }: { attempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
    let lastError: any;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await operation();
        } catch (error: any) {
            lastError = error;
            const permanent =
                error instanceof UnsafeUrlError || (error instanceof HttpStatusError && error.status < 500 && error.status !== 429);
            if (permanent || attempt === attempts || signal?.aborted) break;
            const delay = error instanceof HttpStatusError && error.retryAfterMs ? error.retryAfterMs : baseDelayMs * 2 ** (attempt - 1);
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }
    throw lastError;
}

export { parseRetryAfter };
