import { defineEventHandler, getQuery } from 'h3';

import queueService from '../../../service/queueService';

/** Resumes one paused download (`?pid=`), or the whole queue when no pid is given */
export default defineEventHandler(async (event) => {
    const { pid } = getQuery(event) as { pid?: string };
    if (pid) {
        queueService.resumeItem(pid);
    } else {
        await queueService.resumeQueue();
    }
    return { paused: queueService.isPaused() };
});
