import { and, eq } from 'drizzle-orm';

import { getDatabase } from '../../db/database';
import { IplayarrParameter } from '../../types/IplayarrParameters';
import { IPlayerSearchResult, VideoType } from '../../types/IPlayerSearchResult';
import { cleanTitle, normaliseTitle, parseEpisodeTitle } from '../../utils/vodTitles';
import configService from '../configService';
import catalogueService from './catalogueService';
import { isVodEnabled } from './vodFeature';
import { sanitiseSegment } from './vodNaming';

/**
 * Sonarr and Radarr reach the VOD catalogue through iPlayarr's Newznab indexer and SABnzbd client. This turns their
 * searches into release-like results, and their grabs (the "pid" inside the NZB) back into catalogue items.
 */
export const VOD_PID_PREFIX = 'vod-';
export const isVodPid = (pid: string): boolean => pid.startsWith(VOD_PID_PREFIX);

const pad = (n: number) => String(n).padStart(2, '0');
const MAX_SERIES_EXPANDED = 3;

export interface ArrSearch {
    q?: string;
    season?: number;
    ep?: number;
    year?: number;
    cat?: string[];
    imdbid?: string;
    tmdbid?: string;
    /** For the web UI: a series with no season given is listed episode by episode, across every season */
    explodeSeries?: boolean;
    limit?: number;
}

const releaseName = (title: string, year: number | undefined, quality: string | undefined, episode?: { season: number; episode: number; title?: string }): string => {
    const parts = [sanitiseSegment(title)];
    if (episode) {
        parts.push(`S${pad(episode.season)}E${pad(episode.episode)}`);
        if (episode.title) parts.push(sanitiseSegment(episode.title, 60));
    } else if (year) {
        parts.push(String(year));
    }
    parts.push(quality ? `WEBDL.${quality}` : 'WEBDL');
    return `${parts.join('.')}-VOD`;
};

const vodArrService = {
    async search(input: ArrSearch): Promise<IPlayerSearchResult[]> {
        if (!(await isVodEnabled())) return [];
        const rawQ = (input.q ?? '').trim();
        if (!rawQ && !input.imdbid && !input.tmdbid) return [];
        if (rawQ === '*' && !input.imdbid && !input.tmdbid) return []; // RSS style "everything" queries are for the BBC feed

        // "Show S01E02" typed into q, "Title 2021" and "Title (2021)" are all common
        let season = input.season;
        let ep = input.ep;
        let q = rawQ === '*' ? '' : rawQ;
        const inline = parseEpisodeTitle(q);
        if (inline && season == null) {
            ({ season, episode: ep } = { season: inline.season, episode: inline.episode });
            q = inline.show;
        }
        const cleaned = cleanTitle(q.replace(/\s+((?:19|20)\d{2})$/, ' ($1)'));
        const year = input.year ?? cleaned.year;
        const wantsTv = season != null || input.explodeSeries === true || (input.cat?.length ? input.cat.every((c) => c.startsWith('5')) : false);
        const wantsMovie = season == null && !(input.cat?.length && input.cat.every((c) => c.startsWith('5')));

        const defaultQuality = await configService.getParameter(IplayarrParameter.VOD_DEFAULT_QUALITY);
        const results: IPlayerSearchResult[] = [];
        const add = (r: Omit<IPlayerSearchResult, 'number' | 'request'>) =>
            results.push({ number: results.length, request: { term: rawQ, line: '' }, ...r });

        const base = { q: cleaned.title || undefined, tmdbId: input.tmdbid, imdbId: input.imdbid ? (input.imdbid.startsWith('tt') ? input.imdbid : `tt${input.imdbid}`) : undefined, pageSize: 50, sort: 'relevance' };

        if (wantsMovie && !(input.cat?.length && input.cat.every((c) => c.startsWith('5')))) {
            const found = await catalogueService.search({ ...base, mediaType: 'movie' });
            // Radarr checks the year itself; a film with no year can't be ruled out, so it is offered
            for (const item of found.items.filter((i) => year == null || i.year == null || i.year === year).slice(0, 10)) {
                const preferred = item.sources.find((s) => s.sourceItemId === item.preferredSourceItemId);
                if (!preferred) continue;
                const quality = (await qualityOf(preferred.sourceItemId)) ?? defaultQuality;
                const nzbName = releaseName(item.title, item.year, quality);
                add({ pid: `${VOD_PID_PREFIX}${preferred.sourceItemId}`, title: item.title, nzbName, type: VideoType.MOVIE, channel: preferred.sourceName, vodItemId: item.id });
            }
        }

        if (wantsTv && (season != null || input.explodeSeries)) {
            const found = await catalogueService.search({ ...base, mediaType: 'series' });
            const norm = normaliseTitle(cleaned.title);
            // Episode lists come from the provider on demand, so only series that really are the one asked for are opened
            const exact = found.items.filter((i) => normaliseTitle(i.title) === norm);
            const series = (exact.length ? exact : found.items.filter((i) => normaliseTitle(i.title).startsWith(norm))).slice(0, MAX_SERIES_EXPANDED);
            for (const item of series) {
                if (!item.preferredSourceItemId) continue;
                const quality = (await qualityOf(item.preferredSourceItemId)) ?? defaultQuality;
                const episodes = await catalogueService.getEpisodes(item.preferredSourceItemId);
                const source = item.sources.find((s) => s.sourceItemId === item.preferredSourceItemId);
                for (const episode of episodes.filter((e) => season == null || (e.season === season && (ep == null || e.episode === ep)))) {
                    add({
                        pid: `${VOD_PID_PREFIX}${episode.id}`,
                        title: item.title,
                        nzbName: releaseName(item.title, item.year, quality, episode),
                        type: VideoType.TV,
                        series: episode.season,
                        episode: episode.episode,
                        episodeTitle: episode.title,
                        channel: source?.sourceName ?? 'VOD',
                        vodItemId: item.id,
                    });
                }
            }
        }
        return input.limit ? results.slice(0, input.limit) : results;
    },

    /** The catalogue item behind a grab's pid: a film's source item, or one episode of a series */
    async resolvePid(pid: string): Promise<{ sourceItemId: string; episodeId?: string } | undefined> {
        if (!isVodPid(pid) || !(await isVodEnabled())) return undefined;
        const id = pid.slice(VOD_PID_PREFIX.length);
        const { db, schema } = (await getDatabase()).orm();
        const [movie] = await db.select({ id: schema.vodSourceItems.id }).from(schema.vodSourceItems).where(eq(schema.vodSourceItems.id, id));
        if (movie) return { sourceItemId: movie.id };
        const [episode] = await db
            .select({ id: schema.vodEpisodes.id, sourceItemId: schema.vodEpisodes.sourceItemId })
            .from(schema.vodEpisodes)
            .where(and(eq(schema.vodEpisodes.id, id)));
        return episode ? { sourceItemId: episode.sourceItemId, episodeId: episode.id } : undefined;
    },
};

async function qualityOf(sourceItemId: string): Promise<string | undefined> {
    const found = await catalogueService.getSourceItem(sourceItemId);
    try {
        return found?.row.metadata ? JSON.parse(found.row.metadata).quality : undefined;
    } catch {
        return undefined;
    }
}

export default vodArrService;
