import { SourceType, VodProvider } from '../../../types/vod/VodTypes';
import m3uProvider from './m3uProvider';
import xtreamProvider from './xtreamProvider';

const providers: Record<SourceType, VodProvider> = {
    m3u: m3uProvider,
    xtream: xtreamProvider,
};

/** Adding a provider means implementing VodProvider and registering it here */
export function getProvider(type: SourceType): VodProvider {
    const provider = providers[type];
    if (!provider) throw new Error(`Unsupported source type '${type}'`);
    return provider;
}
