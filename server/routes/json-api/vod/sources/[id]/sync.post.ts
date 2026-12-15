import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3';

import loggingService from '../../../../../service/loggingService';
import sourceService from '../../../../../service/vod/sourceService';
import syncService from '../../../../../service/vod/syncService';
import { ApiError } from '../../../../../types/responses/ApiResponse';

// A sync of a big catalogue takes minutes, so it is started here and followed through the source's status
export default defineEventHandler(async (event) => {
    const id = getRouterParam(event, 'id') as string;
    const source = await sourceService.get(id);
    if (!source) {
        setResponseStatus(event, 404);
        return { error: ApiError.API_NOT_FOUND, message: 'Source not found' };
    }
    if (!source.enabled) {
        setResponseStatus(event, 409);
        return { error: ApiError.INVALID_INPUT, message: 'This source is disabled. Enable it to synchronise.' };
    }
    if (syncService.isRunning(id)) {
        setResponseStatus(event, 409);
        return { error: ApiError.INVALID_INPUT, message: 'This source is already being synchronised' };
    }
    syncService.syncSource(id, 'manual').catch((error) => loggingService.error(`VOD sync failed: ${error?.message ?? error}`));
    setResponseStatus(event, 202);
    return { status: true };
});
