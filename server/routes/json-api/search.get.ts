import { defineEventHandler, getQuery, setResponseStatus } from 'h3';

import searchFacade from '../../facade/searchFacade';
import loggingService from '../../service/loggingService';
import vodArrService from '../../service/vod/vodArrService';
import { IPlayerSearchResult } from '../../types/IPlayerSearchResult';
import { ApiError, ApiResponse } from '../../types/responses/ApiResponse';
import { normaliseTitle } from '../../utils/vodTitles';

const byTitle = (a: IPlayerSearchResult, b: IPlayerSearchResult) =>
    normaliseTitle(a.title).localeCompare(normaliseTitle(b.title)) || (a.series ?? 0) - (b.series ?? 0) || (a.episode ?? 0) - (b.episode ?? 0);

export default defineEventHandler(async (event) => {
    const { q } = getQuery(event) as any;
    // The BBC and the media sources are searched together, and neither can break the other
    const [bbc, vod] = await Promise.allSettled([
        searchFacade.search(q),
        q ? vodArrService.search({ q, explodeSeries: true, limit: 300 }) : Promise.resolve([]),
    ]);
    if (vod.status === 'rejected') {
        loggingService.error(`VOD search failed: ${vod.reason?.message ?? vod.reason}`);
    }
    if (bbc.status === 'rejected' && (vod.status === 'rejected' || vod.value.length === 0)) {
        setResponseStatus(event, 500);
        return { error: ApiError.INTERNAL_ERROR, message: bbc.reason?.message || 'Search failed' } as ApiResponse;
    }
    const results: IPlayerSearchResult[] = [
        ...(bbc.status === 'fulfilled' ? bbc.value : []),
        ...(vod.status === 'fulfilled' ? vod.value : []),
    ];
    // Interlaced: one list ordered by title, then season and episode
    return vod.status === 'fulfilled' && vod.value.length ? results.sort(byTitle) : results;
});
