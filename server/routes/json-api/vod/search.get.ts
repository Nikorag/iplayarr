import { defineEventHandler, getQuery } from 'h3';

import catalogueService from '../../../service/vod/catalogueService';
import { asInt, asList, vodError } from '../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    const q = getQuery(event) as Record<string, any>;
    try {
        return await catalogueService.search({
            q: q.q,
            sourceIds: asList(q.source),
            sourceTypes: asList(q.sourceType),
            categories: asList(q.category),
            genres: asList(q.genre),
            mediaType: q.type,
            year: asInt(q.year),
            yearFrom: asInt(q.yearFrom),
            yearTo: asInt(q.yearTo),
            sort: q.sort,
            page: asInt(q.page),
            pageSize: asInt(q.pageSize),
        });
    } catch (error) {
        return vodError(event, error);
    }
});
