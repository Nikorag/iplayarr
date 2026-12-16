import { Readable } from 'stream';
import { StringDecoder } from 'string_decoder';

/**
 * Yields the objects of a huge top-level JSON array one at a time without holding the whole document in memory.
 * Providers also answer with an object keyed by id instead of an array; that form is read whole (bounded by maxBytes).
 */
export async function* streamJsonArray(stream: Readable, maxBytes = 512 * 1024 * 1024): AsyncGenerator<any> {
    const decoder = new StringDecoder('utf8');
    let bytes = 0;
    let mode: 'unknown' | 'array' | 'object' = 'unknown';
    let depth = 0;
    let inString = false;
    let escaped = false;
    let collecting = false;
    let pieces: string[] = [];
    const whole: string[] = [];

    for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
            stream.destroy();
            throw new Error('The response was larger than iPlayarr is willing to read');
        }
        const text = decoder.write(chunk);
        if (mode === 'object') {
            whole.push(text);
            continue;
        }
        let start = collecting ? 0 : -1;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (mode === 'unknown') {
                if (c === '\uFEFF' || c === ' ' || c === '\n' || c === '\r' || c === '\t') continue;
                if (c === '[') {
                    mode = 'array';
                    depth = 1;
                    continue;
                }
                if (c === '{') {
                    mode = 'object';
                    whole.push(text.slice(i));
                    break;
                }
                throw new Error('The provider did not answer with JSON data');
            }
            if (inString) {
                if (escaped) escaped = false;
                else if (c === '\\') escaped = true;
                else if (c === '"') inString = false;
                continue;
            }
            if (c === '"') inString = true;
            else if (c === '{' || c === '[') {
                if (depth === 1 && c === '{') {
                    collecting = true;
                    start = i;
                }
                depth++;
            } else if (c === '}' || c === ']') {
                depth--;
                if (depth === 1 && collecting && c === '}') {
                    const element = pieces.join('') + text.slice(start, i + 1);
                    pieces = [];
                    collecting = false;
                    start = -1;
                    try {
                        yield JSON.parse(element);
                    } catch {
                        // One malformed element should not lose the rest of the catalogue
                    }
                }
            }
        }
        if (collecting && mode === 'array') {
            pieces.push(text.slice(Math.max(start, 0)));
        }
    }

    if (mode === 'object') {
        let parsed: any;
        try {
            parsed = JSON.parse(whole.join(''));
        } catch {
            throw new Error('The provider answered with malformed JSON');
        }
        const values = Array.isArray(parsed) ? parsed : Object.values(parsed);
        const arrays = values.filter(Array.isArray);
        // {"streams":[...]} style wrapper
        const items = arrays.length === 1 && values.length === 1 ? (arrays[0] as any[]) : values;
        for (const item of items) {
            if (item && typeof item === 'object') yield item;
        }
    } else if (mode === 'unknown') {
        throw new Error('The provider returned an empty response');
    }
}

export interface M3uEntry {
    title: string;
    url: string;
    duration?: number;
    tvgId?: string;
    tvgName?: string;
    tvgLogo?: string;
    group?: string;
    attributes: Record<string, string>;
}

const MAX_LINE = 64 * 1024;

/** Reads "key=value" pairs (quoted either way, or bare) and the trailing ",title" of an #EXTINF line */
export function parseExtinf(line: string): { duration?: number; attributes: Record<string, string>; title: string } {
    let rest = line.replace(/^#EXTINF:/i, '');
    const durationMatch = /^\s*(-?\d+(?:\.\d+)?)/.exec(rest);
    const duration = durationMatch ? Number(durationMatch[1]) : undefined;
    rest = durationMatch ? rest.slice(durationMatch[0].length) : rest;

    const attributes: Record<string, string> = {};
    let i = 0;
    let title = '';
    while (i < rest.length) {
        const c = rest[i];
        if (c === ',') {
            title = rest.slice(i + 1).trim();
            break;
        }
        const key = /^([A-Za-z0-9_.:-]+)=/.exec(rest.slice(i));
        if (!key) {
            i++;
            continue;
        }
        i += key[0].length;
        let value: string;
        const quote = rest[i];
        if (quote === '"' || quote === '\'') {
            const end = rest.indexOf(quote, i + 1);
            value = end === -1 ? rest.slice(i + 1) : rest.slice(i + 1, end);
            i = end === -1 ? rest.length : end + 1;
        } else {
            const end = /[\s,]/.exec(rest.slice(i));
            value = end ? rest.slice(i, i + end.index) : rest.slice(i);
            i += value.length;
        }
        attributes[key[1].toLowerCase()] = value.trim();
    }
    return { duration, attributes, title };
}

const filenameOf = (url: string): string => {
    try {
        const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
        return last.replace(/\.[A-Za-z0-9]{2,4}$/, '');
    } catch {
        return '';
    }
};

/** Streams the entries of an M3U / extended M3U playlist, tolerating \r\n, \r, BOMs, blank lines and missing metadata */
export async function* parseM3u(stream: Readable, maxBytes = 1024 * 1024 * 1024): AsyncGenerator<M3uEntry> {
    const decoder = new StringDecoder('utf8');
    let carry = '';
    let bytes = 0;
    let pending: { title: string; duration?: number; attributes: Record<string, string> } | undefined;
    let group: string | undefined;
    let first = true;

    function* handle(rawLine: string): Generator<M3uEntry> {
        let line = rawLine.trim();
        if (first) {
            line = line.replace(/^\uFEFF/, '');
            first = false;
        }
        if (!line || line.length > MAX_LINE) return;
        if (line.startsWith('#')) {
            if (/^#EXTINF:/i.test(line)) {
                pending = parseExtinf(line);
            } else if (/^#EXTGRP:/i.test(line)) {
                group = line.slice(8).trim();
            }
            return;
        }
        // A URL line. Anything that is not http(s) (rtmp, udp, file...) is left for the caller to count and skip.
        const attrs = pending?.attributes ?? {};
        const tvgName = attrs['tvg-name'];
        yield {
            title: pending?.title || tvgName || filenameOf(line) || line,
            url: line,
            duration: pending?.duration,
            tvgId: attrs['tvg-id'] || undefined,
            tvgName,
            tvgLogo: attrs['tvg-logo'] || undefined,
            group: attrs['group-title'] || group || undefined,
            attributes: attrs,
        };
        pending = undefined;
    }

    for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
            stream.destroy();
            throw new Error('The playlist was larger than iPlayarr is willing to read');
        }
        const lines = (carry + decoder.write(chunk)).split(/\r\n|\n|\r/);
        carry = lines.pop() ?? '';
        if (carry.length > MAX_LINE * 16) carry = '';
        for (const line of lines) yield* handle(line);
    }
    carry += decoder.end();
    if (carry) yield* handle(carry);
}
