import { IplayarrParameter } from '../../types/IplayarrParameters';
import configService from '../configService';

/** The whole VOD feature is off until an administrator turns it on in Settings */
export const isVodEnabled = async (): Promise<boolean> =>
    (await configService.getParameter(IplayarrParameter.VOD_ENABLED)) === 'true';
