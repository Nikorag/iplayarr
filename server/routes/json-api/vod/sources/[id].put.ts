import { defineEventHandler, getRouterParam, readBody, setResponseStatus } from 'h3';

import sourceService from '../../../../service/vod/sourceService';
import { ApiError } from '../../../../types/responses/ApiResponse';
import { vodError } from '../../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    try {
        const updated = await sourceService.update(getRouterParam(event, 'id') as string, await readBody(event));
        if (!updated) {
            setResponseStatus(event, 404);
            return { error: ApiError.API_NOT_FOUND, message: 'Source not found' };
        }
        return updated;
    } catch (error) {
        return vodError(event, error);
    }
});
