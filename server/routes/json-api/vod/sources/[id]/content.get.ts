import { defineEventHandler, getQuery, getRouterParam, setResponseStatus } from 'h3';

import catalogueService from '../../../../../service/vod/catalogueService';
import sourceService from '../../../../../service/vod/sourceService';
import { ApiError } from '../../../../../types/responses/ApiResponse';
import { asInt } from '../../../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    const id = getRouterParam(event, 'id') as string;
    if (!(await sourceService.get(id))) {
        setResponseStatus(event, 404);
        return { error: ApiError.API_NOT_FOUND, message: 'Source not found' };
    }
    const q = getQuery(event) as Record<string, string>;
    return catalogueService.listSourceContent(id, { q: q.q, categoryId: q.category, mediaType: q.type, page: asInt(q.page), pageSize: asInt(q.pageSize) });
});
