import cron, { ScheduledTask } from 'node-cron';

import downloadFacade from '../facade/downloadFacade';
import scheduleFacade from '../facade/scheduleFacade';
import { IplayarrParameter } from '../types/IplayarrParameters';
import configService from './configService';
import episodeCacheService from './episodeCacheService';
import loggingService from './loggingService';
import syncService from './vod/syncService';
import { isVodEnabled } from './vod/vodFeature';


class TaskService {
    #vodTask?: ScheduledTask;

    /** (Re)schedules catalogue synchronisation from the VOD_SYNC_SCHEDULE setting */
    async scheduleVodSync(): Promise<void> {
        this.#vodTask?.stop();
        this.#vodTask = undefined;
        if (!(await isVodEnabled())) {
            return;
        }
        const schedule = (await configService.getParameter(IplayarrParameter.VOD_SYNC_SCHEDULE)) as string;
        if (!schedule || !cron.validate(schedule)) {
            return;
        }
        this.#vodTask = cron.schedule(schedule, () => {
            syncService
                .syncDueSources('scheduled')
                .catch((error) => loggingService.error(`Scheduled VOD sync failed: ${error?.message ?? error}`));
        });
    }

    init(){
        configService.getParameter(IplayarrParameter.REFRESH_SCHEDULE).then((cronSchedule) => {
            cron.schedule(cronSchedule as string, async () => {
                const nativeSearchEnabled = await configService.getParameter(IplayarrParameter.NATIVE_SEARCH);
                // Nothing awaits these, so a rejection would otherwise be unhandled and crash the process
                scheduleFacade
                    .refreshCache(false)
                    .then(() => {
                        if (nativeSearchEnabled == 'false') {
                            return episodeCacheService.recacheAllSeries();
                        }
                    })
                    .catch((error) => loggingService.error(`Scheduled refresh failed: ${error?.message ?? error}`));
                Promise.resolve(downloadFacade.cleanupFailedDownloads()).catch((error) =>
                    loggingService.error(`Cleaning up failed downloads failed: ${error?.message ?? error}`)
                );
            });
        });
    }
}

export default new TaskService();