import { spawn } from 'child_process';

import downloadFacade from '../../facade/downloadFacade';
import { IPlayerSearchResult } from '../../types/IPlayerSearchResult';
import getIplayerExecutableService from '../getIplayerExecutableService';
import loggingService from '../loggingService';
import GetIplayerSearchService from '../search/GetIplayerSearchService';
import { AbstractScheduleService } from './AbstractScheduleService';

class GetIplayerScheduleService implements AbstractScheduleService {
    async refreshCache(): Promise<void> {
        const { exec, args } = await getIplayerExecutableService.getIPlayerExec();

        //Delete failed jobs
        Promise.resolve(downloadFacade.cleanupFailedDownloads()).catch((error) =>
            loggingService.error(`Cleaning up failed downloads failed: ${error?.message ?? error}`)
        );

        //Refresh the cache, and only report it as refreshed once get_iplayer has actually finished
        loggingService.debug(`Executing get_iplayer with args: ${[...args].join(' ')} --cache-rebuild`);
        await new Promise<void>((resolve, reject) => {
            const refreshService = spawn(exec as string, [...args, '--cache-rebuild']);

            refreshService.stdout.on('data', (data) => {
                loggingService.debug(data.toString());
            });

            refreshService.stderr.on('data', (data) => {
                loggingService.error(data.toString());
            });

            refreshService.on('error', (err) => reject(new Error(`Could not run get_iplayer: ${err.message}`)));
            refreshService.on('close', (code) =>
                code === 0 ? resolve() : reject(new Error(`get_iplayer --cache-rebuild exited with code ${code}`))
            );
        });
    }

    async getFeed(): Promise<IPlayerSearchResult[]> {
        return await GetIplayerSearchService.search('*');
    }
}

export default new GetIplayerScheduleService();