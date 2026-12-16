import configService from '../service/configService';
import metricsService from '../service/metricsService';
import { AbstractScheduleService } from '../service/schedule/AbstractScheduleService';
import GetIplayerScheduleService from '../service/schedule/GetIplayerScheduleService';
import NativeScheduleService from '../service/schedule/NativeScheduleService';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { IPlayerSearchResult } from '../types/IPlayerSearchResult';

class ScheduleFacade {
    async refreshCache (force: boolean = true) : Promise<void> {
        const service = await this.#getService();
        try {
            await service.refreshCache(force);
        } catch (error) {
            metricsService.recordRefresh(error);
            throw error;
        }
        metricsService.recordRefresh();
    }

    async getFeed () : Promise<IPlayerSearchResult[]> {
        const service = await this.#getService();
        return await service.getFeed();
    }

    async #getService(): Promise<AbstractScheduleService> {
        const nativeSearchEnabled = await configService.getParameter(IplayarrParameter.NATIVE_SEARCH);
        return nativeSearchEnabled == 'true' ? NativeScheduleService : GetIplayerScheduleService;
    }
}

export default new ScheduleFacade();