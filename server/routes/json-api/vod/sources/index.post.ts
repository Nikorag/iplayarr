import { defineEventHandler, readBody, setResponseStatus } from 'h3';

import loggingService from '../../../../service/loggingService';
import sourceService from '../../../../service/vod/sourceService';
import syncService from '../../../../service/vod/syncService';
import { vodError } from '../../../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    try {
        const created = await sourceService.create(await readBody(event));
        if (created.enabled) {
            // First look at what the source offers, without making the user ask
            syncService.syncSource(created.id, 'manual').catch((error) => loggingService.error(`VOD sync failed: ${error?.message ?? error}`));
        }
        setResponseStatus(event, 201);
        return created;
    } catch (error) {
        return vodError(event, error);
    }
});
