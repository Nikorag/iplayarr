import { randomUUID } from 'crypto';
import dotenv from 'dotenv';

import searchFacade from '../facade/searchFacade';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { QueuedStorage } from '../types/QueuedStorage';

dotenv.config();

const storage: QueuedStorage = new QueuedStorage();

export interface ConfigMap {
    [key: string]: string;
}

// Settings are read constantly (several times per request, thousands of times per schedule refresh), so the
// stored map is held in memory and only re-read after something here changes it.
let cachedConfig: Promise<ConfigMap> | undefined;

function getConfigMap(): Promise<ConfigMap> {
    if (!cachedConfig) {
        const loading: Promise<ConfigMap> = storage.getItem('config').then((config) => config || {});
        cachedConfig = loading;
        // Don't hold on to a failed read
        loading.catch(() => {
            if (cachedConfig === loading) {
                cachedConfig = undefined;
            }
        });
    }
    return cachedConfig;
}

async function updateConfigMap(change: (config: ConfigMap) => void): Promise<void> {
    try {
        await storage.update<ConfigMap>('config', (current) => {
            const config = { ...(current ?? {}) };
            change(config);
            return config;
        });
    } finally {
        cachedConfig = undefined;
    }
}

const configService = {
    /** Drops the in-memory copy of the settings, for when the stored config was changed behind this service's back. */
    invalidateCache: (): void => {
        cachedConfig = undefined;
    },

    getAllConfig: async (): Promise<ConfigMap> => {
        const configMap: ConfigMap = {};
        for (const param of Object.values(IplayarrParameter)) {
            const parameter: string | undefined = await configService.getParameter(param);
            if (parameter) {
                configMap[param] = parameter;
            }
        }
        return configMap;
    },

    defaultConfigMap: {
        DEBUG: 'false',
        ACTIVE_LIMIT: '3',
        REFRESH_SCHEDULE: '0 * * * *',
        AUTH_USERNAME: 'admin',
        AUTH_PASSWORD: '$2b$10$4fiP4.TMyY3v08NQaQGPR.8HBbqXUlTNbQ11YWpTT9ptMCZFCRoeq',
        FALLBACK_FILENAME_SUFFIX: 'WEB.H264-BBC',
        MOVIE_FILENAME_TEMPLATE: '{{#if synonym}}{{synonym}}{{else}}{{title}}{{/if}}.WEBDL.{{quality}}-BBC',
        TV_FILENAME_TEMPLATE:
            '{{#if synonym}}{{synonym}}{{else}}{{title}}{{/if}}.S{{season}}E{{episode}}{{#if episodeTitle}}.{{episodeTitle}}{{/if}}.WEBDL.{{quality}}-BBC',
        VIDEO_QUALITY: 'hd',
        RSS_FEED_HOURS: '48',
        NATIVE_SEARCH: 'true',
        ARCHIVE_ENABLED: 'false',
        DOWNLOAD_CLIENT: 'GET_IPLAYER',
        OUTPUT_FORMAT: 'mp4',
        AUTH_TYPE: 'form',
        LIVE_TV_ENABLED: 'false',
        LIVE_TV_MODE: 'redirect',
        VOD_ENABLED: 'false',
        VOD_DOWNLOAD_MODE: 'ffmpeg',
        VOD_STRM_URL: 'direct',
        FFMPEG_EXEC: 'ffmpeg',
        VOD_SYNC_SCHEDULE: '0 */6 * * *',
        VOD_SYNC_CONCURRENCY: '2',
        VOD_MAX_ITEMS_PER_SOURCE: '250000',
        VOD_ALLOW_PRIVATE_NETWORKS: 'false',
        VOD_DEFAULT_QUALITY: '1080p',
    } as ConfigMap,

    getParameter: async (parameter: IplayarrParameter): Promise<string | undefined> => {
        const configMap = await getConfigMap();
        return (
            configMap[parameter.toString()] ||
            process.env[parameter.toString()] ||
            configService.defaultConfigMap[parameter.toString()]
        );
    },

    getParameters: async (...parameters: IplayarrParameter[]): Promise<(string | undefined)[]> => {
        return await Promise.all(parameters.map(configService.getParameter));
    },

    // Sonarr, Radarr and Prowlarr all authenticate with the API key, and the Newznab/SABnzbd endpoints
    // reject every request while none is set, so make sure a fresh install has one.
    ensureApiKey: async (): Promise<void> => {
        if (!(await configService.getParameter(IplayarrParameter.API_KEY))) {
            await configService.setParameter(IplayarrParameter.API_KEY, randomUUID());
        }
    },

    setParameter: async (parameter: IplayarrParameter, value: string): Promise<void> => {
        const oldValue = (await getConfigMap())[parameter];
        await updateConfigMap((config) => {
            config[parameter] = value;
        });
        if (parameter == IplayarrParameter.NATIVE_SEARCH && oldValue != value) {
            searchFacade.clearSearchCache();
        }
    },

    removeParameter: async (parameter: IplayarrParameter): Promise<void> => {
        await updateConfigMap((config) => {
            delete config[parameter];
        });
    },
};

export default configService;
