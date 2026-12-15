import { defineNitroPlugin } from 'nitropack/runtime';

import { migrateFromRedisIfNeeded } from '../migration/redisMigrationService';
import sessionService from '../service/auth/sessionService';
import configService from '../service/configService';
import loggingService from '../service/loggingService';
import StatisticsService from '../service/stats/StatisticsService';
import taskService from '../service/taskService';
import sourceService from '../service/vod/sourceService';
import { IplayarrParameter } from '../types/IplayarrParameters';

// A fresh install can be logged in to with admin/admin until the password is changed, so keep saying so
const warnAboutDefaultPassword = async () => {
    const [authType, password] = await configService.getParameters(
        IplayarrParameter.AUTH_TYPE,
        IplayarrParameter.AUTH_PASSWORD
    );
    if (authType == 'form' && password === configService.defaultConfigMap.AUTH_PASSWORD) {
        loggingService.error(
            'iPlayarr is still using the default login (admin/admin). Change the password in Settings before exposing it to a network you do not trust.'
        );
    }
};

const start = async () => {
    // Open the database (applying schema migrations) and import any legacy Redis data before serving requests
    await migrateFromRedisIfNeeded((...args) => loggingService.log(...args));

    await configService.ensureApiKey();
    await warnAboutDefaultPassword();

    await sourceService.recoverInterrupted().catch((error) => loggingService.error(`Could not reset VOD sync state: ${error?.message ?? error}`));
    sessionService.startPurging();
    StatisticsService.setUptime();
    taskService.init();
    await taskService.scheduleVodSync().catch((error) => loggingService.error(`Could not schedule VOD sync: ${error?.message ?? error}`));
    loggingService.log('iPlayarr started');
};

export default defineNitroPlugin((nitroApp) => {
    const started = start();
    started.catch((error) => {
        loggingService.error(`Failed to start iPlayarr: ${error?.message ?? error}`);
        process.exit(1);
    });

    // Plugins aren't awaited, so hold requests until startup (database + legacy import) has finished
    nitroApp.hooks.hook('request', () => started);
});
