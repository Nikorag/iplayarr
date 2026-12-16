import { createHash } from 'crypto';

export interface CleanedTitle {
    /** The title to show: provider decoration removed, otherwise as written */
    title: string;
    /** Lowercase, accent-free, punctuation-free form used to recognise the same title elsewhere */
    norm: string;
    year?: number;
}

const TAG =
    /^(?:4k|uhd|fhd|hd|sd|hevc|x26[45]|h26[45]|hdr|\d{3,4}p|multi[\w\s-]*|sub[\w\s-]*|dub[\w\s-]*|vost[\w]*|vf|vo|[a-z]{2,3}|new|cam|ts)$/i;
const BRACKETS = /\s*[[(]([^\])]{1,24})[\])]/g;
const LANGUAGE_PREFIX = /^\s*(?:\|[A-Za-z]{2,4}\|\s*|[A-Z]{2,3}\s*[-|:]\s+)/;

const maxYear = () => new Date().getFullYear() + 1;

export const isPlausibleYear = (value: unknown): value is number => {
    const year = Number(value);
    return Number.isInteger(year) && year >= 1888 && year <= maxYear();
};

/** Removes provider decoration ("EN - ", "[4K]") and pulls out a year written as (2019) or [2019] */
export function cleanTitle(raw: string): CleanedTitle {
    let title = String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
    title = title.replace(LANGUAGE_PREFIX, '');
    let year: number | undefined;
    title = title.replace(BRACKETS, (match, inner: string) => {
        const trimmed = inner.trim();
        if (/^\d{4}$/.test(trimmed) && isPlausibleYear(trimmed)) {
            year ??= Number(trimmed);
            return '';
        }
        return TAG.test(trimmed) ? '' : match;
    });
    title = title.replace(/\s+/g, ' ').replace(/[\s\-–|:]+$/, '').trim();
    return { title: title || String(raw ?? '').trim(), norm: normaliseTitle(title), year };
}

export function normaliseTitle(title: string): string {
    return title
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/['’`]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

export const matchKey = (mediaType: string, norm: string, year?: number | null): string =>
    `${mediaType}|${norm}|${year ?? ''}`;

const EPISODE_PATTERNS = [
    /^(?<show>.*?)[\s._-]+S(?<season>\d{1,2})[\s._-]*E(?<episode>\d{1,3})(?:[\s._-]+(?<name>.*))?$/i,
    /^(?<show>.*?)[\s._-]+(?<season>\d{1,2})x(?<episode>\d{2,3})(?:[\s._-]+(?<name>.*))?$/i,
];

export interface ParsedEpisode {
    show: string;
    season: number;
    episode: number;
    episodeTitle?: string;
}

/** Recognises "Show Name S01E02 Episode Title" and "Show Name 1x02" */
export function parseEpisodeTitle(raw: string): ParsedEpisode | undefined {
    for (const pattern of EPISODE_PATTERNS) {
        const match = pattern.exec(raw.trim());
        if (match?.groups && match.groups.show.trim()) {
            return {
                show: match.groups.show.trim(),
                season: Number(match.groups.season),
                episode: Number(match.groups.episode),
                episodeTitle: match.groups.name?.trim() || undefined,
            };
        }
    }
    return undefined;
}

/** A resolution hint from provider decoration such as "[4K]" or "FHD", for release names Sonarr/Radarr can rank */
export function detectQuality(...texts: (string | undefined)[]): string | undefined {
    const text = texts.filter(Boolean).join(' ');
    if (/\b(2160p?|4k|uhd)\b/i.test(text)) return '2160p';
    if (/\b(1080p?|fhd|full\s?hd)\b/i.test(text)) return '1080p';
    if (/\b720p?\b/i.test(text)) return '720p';
    if (/\b(480p?|sd)\b/i.test(text)) return '480p';
    return undefined;
}

export const sha1 = (value: string): string => createHash('sha1').update(value).digest('hex');

/** "|Action|Drama|" form of a list of genres (empty when there are none) */
export function packGenres(genres: string[] | undefined): string | undefined {
    const cleaned = [...new Set((genres ?? []).map((genre) => genre.trim()).filter(Boolean))].map((genre) => genre.replace(/\|/g, '/'));
    return cleaned.length ? `|${cleaned.join('|')}|` : undefined;
}

export const unpackGenres = (packed: string | null | undefined): string[] => (packed ?? '').split('|').filter(Boolean);

export const splitGenres = (raw: unknown): string[] =>
    typeof raw === 'string' ? raw.split(/[,/;|]/).map((genre) => genre.trim()).filter(Boolean) : [];

export const toYear = (value: unknown): number | undefined => {
    if (value == null) return undefined;
    const match = /\b(18[89]\d|19\d\d|20\d\d)\b/.exec(String(value));
    return match && isPlausibleYear(match[1]) ? Number(match[1]) : undefined;
};

export const toNumber = (value: unknown): number | undefined => {
    if (value == null || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

export const clampRating = (value: unknown): number | undefined => {
    const rating = toNumber(value);
    return rating == null || rating <= 0 ? undefined : Math.min(rating, 10);
};

/** Only http(s) artwork is kept: provider metadata must never be able to point at anything else */
export const safeImageUrl = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return /^https?:\/\//i.test(trimmed) && trimmed.length < 2048 ? trimmed : undefined;
};

/** Parses "01:32:10", "92 min" or 5530 into seconds */
export function parseDuration(value: unknown): number | undefined {
    if (value == null || value === '') return undefined;
    if (typeof value === 'number') return value > 0 ? Math.round(value) : undefined;
    const text = String(value).trim();
    const clock = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text);
    if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    const minutes = /^(\d+)\s*(?:min|m)/i.exec(text);
    if (minutes) return Number(minutes[1]) * 60;
    const seconds = Number(text);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : undefined;
}
