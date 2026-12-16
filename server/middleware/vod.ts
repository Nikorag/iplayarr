import { defineEventHandler, setResponseStatus } from 'h3';

import { isVodEnabled } from '../service/vod/vodFeature';
import { ApiError, ApiResponse } from '../types/responses/ApiResponse';

// With the feature switched off its API and playback links do not exist at all
export default defineEventHandler(async (event) => {
    const path = event.path.split('?')[0];
    if (!path.startsWith('/json-api/vod/') && !path.startsWith('/vod/play/')) {
        return;
    }
    if (!(await isVodEnabled())) {
        setResponseStatus(event, 404);
        return { error: ApiError.API_NOT_FOUND } as ApiResponse;
    }
});
