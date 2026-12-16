import { PinnedEpisode, SeasonRule, Synonym } from '../types/Synonym';
import { isValidPid } from './security';

export interface Numbered {
    pid?: string;
    series?: number;
    episode?: number;
}

/**
 * The season and episode Sonarr knows a programme by, given how iPlayer numbers it and what the synonym says.
 * A pinned programme wins, then a rule for its series, then the plain season offset.
 */
export function sonarrNumbering(result: Numbered, synonym?: Synonym): { season?: number; episode?: number } {
    const pinned = result.pid ? synonym?.pinnedEpisodes?.find(({ pid }) => pid === result.pid) : undefined;
    if (pinned) return { season: pinned.season, episode: pinned.episode };

    const rule = result.series != null ? synonym?.seasonRules?.find(({ series }) => series === result.series) : undefined;
    if (rule) {
        return { season: rule.season, episode: result.episode != null ? result.episode + rule.episodeOffset : undefined };
    }
    return {
        season: result.series != null ? result.series + (synonym?.seasonOffset ?? 0) : undefined,
        episode: result.episode,
    };
}

const whole = (value: unknown, min: number, max: number): number | undefined =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
        ? (Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : undefined)
        : undefined;

/** Cleans the rules in a synonym a user sent. Returns what to keep, or throws an Error saying what is wrong with them. */
export function cleanNumberingRules(input: { seasonRules?: unknown; pinnedEpisodes?: unknown }): { seasonRules?: SeasonRule[]; pinnedEpisodes?: PinnedEpisode[] } {
    const out: { seasonRules?: SeasonRule[]; pinnedEpisodes?: PinnedEpisode[] } = {};

    if (input.seasonRules != null) {
        if (!Array.isArray(input.seasonRules)) throw new Error('Season rules must be a list');
        const rules = input.seasonRules.map((raw: any, i: number): SeasonRule => {
            const series = whole(raw?.series, 0, 999);
            const season = whole(raw?.season, 0, 999);
            const episodeOffset = whole(raw?.episodeOffset ?? 0, -9999, 9999);
            if (series === undefined || season === undefined || episodeOffset === undefined) {
                throw new Error(`Season rule ${i + 1} needs whole numbers for the series, the season and the episode offset`);
            }
            return { series, season, episodeOffset };
        });
        const seen = new Set<number>();
        for (const { series } of rules) {
            if (seen.has(series)) throw new Error(`There is more than one season rule for series ${series}`);
            seen.add(series);
        }
        if (rules.length) out.seasonRules = rules;
    }

    if (input.pinnedEpisodes != null) {
        if (!Array.isArray(input.pinnedEpisodes)) throw new Error('Pinned episodes must be a list');
        const pins = input.pinnedEpisodes.map((raw: any, i: number): PinnedEpisode => {
            const season = whole(raw?.season, 0, 999);
            const episode = whole(raw?.episode, 0, 9999);
            const pid = typeof raw?.pid === 'string' ? raw.pid.trim() : '';
            if (!isValidPid(pid)) throw new Error(`Pinned episode ${i + 1} needs an iPlayer programme id such as m002d3lr`);
            if (season === undefined || episode === undefined) throw new Error(`Pinned episode ${i + 1} needs whole numbers for the season and the episode`);
            return { pid, season, episode };
        });
        const seen = new Set<string>();
        for (const { pid } of pins) {
            if (seen.has(pid)) throw new Error(`${pid} is pinned more than once`);
            seen.add(pid);
        }
        if (pins.length) out.pinnedEpisodes = pins;
    }
    return out;
}

/** `S2 -> S2 +13` per line: iPlayer's series 2 is season 2, and its episodes are shifted by 13 */
export const formatSeasonRules = (rules: SeasonRule[] = []): string =>
    rules.map(({ series, season, episodeOffset }) => `S${series} -> S${season} ${episodeOffset >= 0 ? '+' : ''}${episodeOffset}`).join('; ');

export function parseSeasonRules(text: string): SeasonRule[] {
    return text
        .split(/[\r\n;]+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const match = /^S(\d+)\s*(?:->|=>|→)\s*S(\d+)\s*([+-]\s*\d+)?$/i.exec(line);
            if (!match) throw new Error(`'${line}' isn't a season rule. Write it like: S2 -> S2 +13`);
            return { series: Number(match[1]), season: Number(match[2]), episodeOffset: Number((match[3] ?? '0').replace(/\s+/g, '')) };
        });
}

/** `m002d3lr -> S01E05` per line */
export const formatPinnedEpisodes = (pins: PinnedEpisode[] = []): string =>
    pins.map(({ pid, season, episode }) => `${pid} -> S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`).join('; ');

export function parsePinnedEpisodes(text: string): PinnedEpisode[] {
    return text
        .split(/[\r\n;]+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const match = /^(.+?)\s*(?:->|=>|→)\s*S(\d+)E(\d+)$/i.exec(line);
            // Either the bare programme id, or an iPlayer address that contains it
            const pid = match && (/\/(?:episode|episodes|programmes)\/([A-Za-z0-9]+)/.exec(match[1])?.[1] ?? (/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(match[1]) ? match[1] : undefined));
            if (!match || !pid) throw new Error(`'${line}' isn't a pinned episode. Write it like: m002d3lr -> S01E05`);
            return { pid, season: Number(match[2]), episode: Number(match[3]) };
        });
}

export type SynonymWithText = Synonym & { seasonRulesText?: string; pinnedEpisodesText?: string };

/**
 * A synonym as sent by the web form or the API. The rules may come as lists, or as the text the form uses
 * (`seasonRulesText`, `pinnedEpisodesText`). Throws an Error saying what's wrong if they don't make sense.
 */
export function synonymFromRequest(body: SynonymWithText): Synonym {
    const { seasonRulesText, pinnedEpisodesText, ...synonym } = body;
    const rules = cleanNumberingRules({
        seasonRules: typeof seasonRulesText === 'string' ? parseSeasonRules(seasonRulesText) : synonym.seasonRules,
        pinnedEpisodes: typeof pinnedEpisodesText === 'string' ? parsePinnedEpisodes(pinnedEpisodesText) : synonym.pinnedEpisodes,
    });
    delete synonym.seasonRules;
    delete synonym.pinnedEpisodes;
    return { ...synonym, ...rules };
}

/** A synonym for the web form: the rules also written as text */
export const synonymForClient = (synonym: Synonym): SynonymWithText => ({
    ...synonym,
    seasonRulesText: formatSeasonRules(synonym.seasonRules),
    pinnedEpisodesText: formatPinnedEpisodes(synonym.pinnedEpisodes),
});
