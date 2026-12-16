import { IplayarrParameter } from '../../../types/IplayarrParameters';
import { LoadedSource } from '../../../types/vod/VodTypes';
import { UrlPolicy } from '../../../utils/safeHttp';
import configService from '../../configService';

export const USER_AGENT = 'iPlayarr';

/**
 * The host the administrator typed in is trusted to live on a private network (a Xtream server on the LAN is
 * normal). Anything a provider points us at beyond that, via a playlist entry or redirect, must be public.
 */
export async function policyFor(source: Pick<LoadedSource, 'secret'> & { config?: Pick<LoadedSource['config'], 'proxy'> }): Promise<UrlPolicy> {
    let host: string | undefined;
    try {
        host = new URL(source.secret.url).hostname.toLowerCase();
    } catch {
        host = undefined;
    }
    return {
        trustedHosts: host ? [host] : [],
        proxy: source.config?.proxy || undefined,
        allowPrivate: (await configService.getParameter(IplayarrParameter.VOD_ALLOW_PRIVATE_NETWORKS)) === 'true',
    };
}
