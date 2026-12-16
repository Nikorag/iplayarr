import { defineEventHandler, getQuery } from 'h3';

import queueService from '../../../service/queueService';

/** Pauses one waiting download (`?pid=`), or the whole queue when no pid is given */
export default defineEventHandler((event) => {
    const { pid } = getQuery(event) as { pid?: string };
    if (pid) {
        queueService.pauseItem(pid);
    } else {
        queueService.pauseQueue();
    }
    return { paused: queueService.isPaused() };
});
