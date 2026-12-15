import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3';

import sourceService from '../../../../service/vod/sourceService';
import { ApiError } from '../../../../types/responses/ApiResponse';
import { vodError } from '../../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    try {
        if (!(await sourceService.remove(getRouterParam(event, 'id') as string))) {
            setResponseStatus(event, 404);
            return { error: ApiError.API_NOT_FOUND, message: 'Source not found' };
        }
        return { status: true };
    } catch (error) {
        return vodError(event, error);
    }
});
