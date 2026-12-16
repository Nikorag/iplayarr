import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3';

import { getProvider } from '../../../../../service/vod/providers';
import sourceService from '../../../../../service/vod/sourceService';
import { ApiError } from '../../../../../types/responses/ApiResponse';

export default defineEventHandler(async (event) => {
    const id = getRouterParam(event, 'id') as string;
    const source = await sourceService.load(id);
    if (!source) {
        setResponseStatus(event, 404);
        return { error: ApiError.API_NOT_FOUND, message: 'Source not found' };
    }
    const result = await getProvider(source.type).testConnection(source);
    await sourceService.recordTest(id, result);
    return result;
});
