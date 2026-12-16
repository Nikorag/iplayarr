import { getQuery, H3Event, setHeader } from 'h3';
import { Builder } from 'xml2js';

import searchFacade from '../../facade/searchFacade';
import loggingService from '../../service/loggingService';
import statisticsService from '../../service/stats/StatisticsService';
import vodArrService, { isVodPid } from '../../service/vod/vodArrService';
import { SearchHistoryEntry } from '../../types/data/SearchHistoryEntry';
import { IPlayerSearchResult, VideoType } from '../../types/IPlayerSearchResult';
import { NewzNabAttr, NewzNabSearchResponse } from '../../types/responses/newznab/NewzNabSearchResponse';
import { buildNZBDownloadLink, getNZBDownloadBaseUrl } from '../../utils/Utils';

interface SearchRequest {
    q: string;
    season?: number;
    ep?: number;
    cat?: string;
    app?: string;
    year?: string;
    imdbid?: string;
    tmdbid?: string;
}

export default async (event: H3Event) => {
    const query = getQuery(event);
    const { q, season, ep, cat: catList, app, year, imdbid, tmdbid } = query as any as SearchRequest;
    const cat: string[] | undefined = catList ? catList.split(',') : undefined;
    const searchTerm = q || '*';
    let results: IPlayerSearchResult[] = await searchFacade.search(searchTerm, season, ep);

    // The VOD catalogue is searched alongside the BBC; a problem there must never break the BBC results
    try {
        const vod = await vodArrService.search({
            q,
            season: season != null && season !== '' as any ? Number(season) : undefined,
            ep: ep != null && ep !== '' as any ? Number(ep) : undefined,
            year: year ? Number(year) : undefined,
            cat,
            imdbid,
            tmdbid,
        });
        results = [...results, ...vod];
    } catch (error: any) {
        loggingService.error(`VOD search failed: ${error?.message ?? error}`);
    }

    if (cat) {
        results = results.filter(({ type }) => categoriesForType(type).some((category) => cat.includes(category)));
    }

    const historyEntry: SearchHistoryEntry = {
        term: searchTerm,
        results: results.length,
        appId: app,
        series: season,
        episode: ep,
        time: new Date().getTime()
    };
    statisticsService.addSearch(historyEntry);

    const date: Date = new Date();
    date.setMinutes(date.getMinutes() - 720);

    const pubDate: string = date.toUTCString().replace('GMT', '+0000');

    // Resolved once: looking the app up for each of ~1,000 feed items was a database read per item
    const downloadBaseUrl = await getNZBDownloadBaseUrl(event, app);
    const items = results.map((result) => {
            const downloadLink = buildNZBDownloadLink(downloadBaseUrl, result, query.apikey as string, app);
            return {
                title: result.nzbName,
                description: result.nzbName,
                guid: isVodPid(result.pid) ? `iplayarr:${result.pid}` : `https://www.bbc.co.uk/iplayer/episodes/${result.pid}`,
                comments: isVodPid(result.pid) ? `iplayarr:${result.pid}` : `https://www.bbc.co.uk/iplayer/episodes/${result.pid}`,
                size: result.size ? String(result.size * 1048576) : '2147483648',
                category: categoriesForType(result.type),
                pubDate: result.pubDate ? result.pubDate.toUTCString().replace('GMT', '+0000') : pubDate,
                'newznab:attr': [
                    ...createCategoryAttributes(result.type),
                    { $: { name: 'language', value: 'English' } },
                    { $: { name: 'files', value: '1' } },
                    { $: { name: 'grabs', value: '0' } },
                ],
                link: downloadLink,
                enclosure: {
                    $: {
                        url: downloadLink,
                        length: result.size ? String(result.size * 1048576) : '2147483648',
                        type: 'application/x-nzb',
                    },
                },
            };
    });

    const searchResponse: NewzNabSearchResponse = {
        $: {
            version: '1.0',
            'xmlns:atom': 'http://www.w3.org/2005/Atom',
            'xmlns:newznab': 'http://www.newznab.com/DTD/2010/feeds/attributes/',
        },
        channel: {
            'atom:link': { $: { rel: 'self', type: 'application/rss+xml' } },
            title: 'iPlayarr',
            item: items,
        },
    } as NewzNabSearchResponse;

    const builder = new Builder({ headless: false, xmldec: { version: '1.0', encoding: 'UTF-8' } });
    const xml = builder.buildObject({ rss: searchResponse });

    setHeader(event, 'Content-Type', 'application/xml');
    return xml;
};

function categoriesForType(type: VideoType): string[] {
    switch (type) {
        case VideoType.MOVIE:
            return ['2000', '2040'];
        case VideoType.TV:
            return ['5000', '5040'];
        case VideoType.UNKNOWN:
            return [];
    }
}

function createCategoryAttributes(type: VideoType): NewzNabAttr[] {
    return categoriesForType(type).map((value) => ({ $: { name: 'category', value } }));
}
