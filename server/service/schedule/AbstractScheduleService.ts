import { IPlayerSearchResult } from '../../types/IPlayerSearchResult';

export interface AbstractScheduleService {
    refreshCache (force?: boolean) : Promise<void>;
    getFeed () : Promise<IPlayerSearchResult[]>;
}