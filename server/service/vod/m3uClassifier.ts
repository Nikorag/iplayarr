import { M3uEntry, parseExtinf } from '../../utils/streamParsers';
import { parseEpisodeTitle } from '../../utils/vodTitles';

export type M3uKind = 'movie' | 'episode' | 'live' | 'ambiguous';

export interface M3uClassification {
    kind: M3uKind;
    /** Positive leans VOD, negative leans live */
    score: number;
    reasons: string[];
}

const VIDEO_FILE = /\.(mp4|mkv|avi|mov|m4v|wmv|webm|mpg|mpeg|flv)$/i;
const LIVE_STREAM = /\.(ts|m3u8)$/i;
const MOVIE_GROUP = /\b(movies?|films?|vod|cinema|pel[ií]culas?|cine|filme)\b/i;
const SERIES_GROUP = /\b(series|shows?|tv shows?|seasons?|episodes?|s[eé]ries|serien)\b/i;
const LIVE_GROUP = /\b(live|news|sports?|radio|24\/7|channels?|ppv|events?|iptv)\b/i;

/**
 * Decides whether a playlist entry is a film, an episode, live TV, or unclear. Playlists mix all three, and no single
 * signal is reliable (a .mp4 URL can be a looping channel; plenty of VOD has no extension), so signals are scored.
 * The score and reasons are kept with the item so the rules can be improved without re-reading the playlist.
 */
export function classifyM3uEntry(entry: Pick<M3uEntry, 'title' | 'url' | 'duration' | 'tvgId' | 'group'>): M3uClassification {
    let score = 0;
    const reasons: string[] = [];
    const add = (points: number, reason: string) => {
        score += points;
        reasons.push(`${points > 0 ? '+' : ''}${points} ${reason}`);
    };

    let path = '';
    try {
        path = decodeURIComponent(new URL(entry.url).pathname).toLowerCase();
    } catch {
        path = entry.url.toLowerCase();
    }

    // Xtream style paths are the strongest evidence there is
    let episodic = false;
    if (/(^|\/)series\//.test(path)) {
        add(4, 'path contains /series/');
        episodic = true;
    } else if (/(^|\/)(movie|movies|vod)\//.test(path)) {
        add(4, 'path contains /movie/');
    } else if (/(^|\/)live\//.test(path)) {
        add(-4, 'path contains /live/');
    }

    if (VIDEO_FILE.test(path)) add(2, 'video file extension');
    else if (LIVE_STREAM.test(path)) add(-1, 'stream extension (.ts/.m3u8)');
    else if (!/\.[a-z0-9]{2,5}$/.test(path)) add(-1, 'no file extension');

    // A known, finite running time means it has an end
    if (entry.duration != null && entry.duration >= 60) add(3, `duration ${entry.duration}s`);
    else if (entry.duration != null && entry.duration > 0) add(-1, 'very short duration');

    const group = entry.group ?? '';
    if (SERIES_GROUP.test(group)) {
        add(2, 'series-like group');
        episodic = true;
    } else if (MOVIE_GROUP.test(group)) add(2, 'movie-like group');
    if (LIVE_GROUP.test(group) && !MOVIE_GROUP.test(group) && !SERIES_GROUP.test(group)) add(-3, 'live-like group');

    // EPG ids belong to channels
    if (entry.tvgId && /\.[a-z]{2,3}$|^[a-z0-9]+\.[a-z0-9]+$/i.test(entry.tvgId)) add(-1, 'tvg-id looks like an EPG channel id');

    const episode = parseEpisodeTitle(entry.title);
    if (episode) {
        add(2, 'title has season/episode numbering');
        episodic = true;
    }
    if (/\((?:19|20)\d{2}\)\s*$/.test(entry.title)) add(1, 'title ends with a year');

    const kind: M3uKind = score >= 2 ? (episodic ? 'episode' : 'movie') : score <= -2 ? 'live' : 'ambiguous';
    return { kind, score, reasons };
}

export { parseExtinf };
