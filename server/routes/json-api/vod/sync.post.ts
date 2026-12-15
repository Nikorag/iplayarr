import { defineEventHandler, setResponseStatus } from 'h3';

import loggingService from '../../../service/loggingService';
import syncService from '../../../service/vod/syncService';

export default defineEventHandler((event) => {
    syncService.syncDueSources('manual').catch((error) => loggingService.error(`VOD sync failed: ${error?.message ?? error}`));
    setResponseStatus(event, 202);
    return { status: true };
});
