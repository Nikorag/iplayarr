import { defineEventHandler, readBody, setResponseStatus } from 'h3';

import vodDownloadService from '../../../service/vod/vodDownloadService';
import { ApiError } from '../../../types/responses/ApiResponse';
import { vodError } from '../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    const { sourceItemId, episodeId } = (await readBody(event)) ?? {};
    if (typeof sourceItemId !== 'string' || !sourceItemId || (episodeId != null && typeof episodeId !== 'string')) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT, message: 'Choose a source option to download' };
    }
    try {
        return { status: true, ...(await vodDownloadService.enqueue(sourceItemId, episodeId || undefined)) };
    } catch (error) {
        return vodError(event, error);
    }
});
