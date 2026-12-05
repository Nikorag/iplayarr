import { v4 } from 'uuid';

import arrFacade from '../facade/arrFacade';
import nzbFacade from '../facade/nzbFacade';
import { App } from '../types/App';
import { appCategories, AppFeature, appFeatures, AppType } from '../types/AppType';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { QueuedStorage } from '../types/QueuedStorage';
import { CreateDownloadClientForm } from '../types/requests/form/CreateDownloadClientForm';
import { CreateIndexerForm } from '../types/requests/form/CreateIndexerForm';
import { getBasePath } from '../utils/basePath';
import configService from './configService';
import socketService from './socketService';

const storage: QueuedStorage = new QueuedStorage();

const appService = {
    getAllApps: async (): Promise<App[]> => {
        return (await storage.getItem('apps')) || [];
    },

    getApp: async (id: string): Promise<App | undefined> => {
        const allApps: App[] = await appService.getAllApps();
        return allApps.find(({ id: app_id }) => app_id == id);
    },

    removeApp: async (id: string): Promise<boolean> => {
        await storage.update<App[]>('apps', (apps) => (apps ?? []).filter(({ id: app_id }) => app_id != id));
        return true;
    },

    updateApp: async (form: Partial<App>): Promise<App | undefined> => {
        if (form.id) {
            // Replaced in a single step: removing and re-adding left a window where the app didn't exist
            let updated: App | undefined;
            await storage.update<App[]>('apps', (apps) => {
                const existing = (apps ?? []).find(({ id }) => id == form.id);
                if (!existing) {
                    return apps ?? [];
                }
                updated = { ...existing, ...form } as App;
                return [...(apps ?? []).filter(({ id }) => id != form.id), updated];
            });
            return updated;
        }
        return;
    },

    addApp: async (form: App): Promise<App | undefined> => {
        if (!form.id) {
            const id = v4();
            form.id = id;
        }
        await storage.update<App[]>('apps', (apps) => [...(apps ?? []), form]);
        return form;
    },

    createUpdateIntegrations: async (input: App, allowCreate: boolean = true): Promise<App> => {
        let form = input;
        const features: AppFeature[] = appFeatures[form.type];

        for (const feature of features) {
            form = await createUpdateFeature[feature](form, allowCreate);
        }

        await appService.updateApp(form);
        return form;
    },

    updateApiKey: async (): Promise<void> => {
        const allApps: App[] = await appService.getAllApps();
        const apiKeyApps: App[] = allApps.filter(({ type }) => appFeatures[type].includes(AppFeature.CALLBACK));

        apiKeyApps.forEach((app: App) => {
            socketService.emit('app_update_status', { id: app.id, status: 'In Progress' });

            appService
                .createUpdateIntegrations(app)
                .then(() => {
                    socketService.emit('app_update_status', { id: app.id, status: 'Complete' });
                })
                .catch((err) => {
                    socketService.emit('app_update_status', { id: app.id, status: 'Error', message: err.message });
                });
        });
    },

    testAppConnection: async (form: App): Promise<string | boolean> => {
        switch (form.type) {
            case AppType.PROWLARR:
            case AppType.RADARR:
            case AppType.SONARR: {
                return await arrFacade.testConnection(form);
            }
            case AppType.NZBGET:
            case AppType.SABNZBD: {
                return await nzbFacade.testConnection(
                    form.type.toString().toLowerCase(),
                    form.url,
                    form.api_key,
                    form.username,
                    form.password
                );
            }
            default:
                return false;
        }
    },
};

// *arr apps authenticate against iPlayarr with its API key, so creating a download client or indexer
// without one can only fail with an unhelpful "Request failed" error from the other side.
function requireApiKey(apiKey: string | undefined, type: 'download_client' | 'indexer'): void {
    if (!apiKey) {
        throw {
            message: 'iPlayarr has no API key. Set one in Settings and save before adding Sonarr/Radarr.',
            type,
        };
    }
}

const createUpdateFeature: Record<AppFeature, (form: App, allowCreate: boolean) => Promise<App>> =
    {
        [AppFeature.DOWNLOAD_CLIENT]: async (
            form: App,
            allowCreate: boolean = true
        ): Promise<App> => {
            const API_KEY: string = (await configService.getParameter(IplayarrParameter.API_KEY)) as string;

            if (form.download_client?.name) {
                requireApiKey(API_KEY, 'download_client');
                const createDownloadClientForm: CreateDownloadClientForm = {
                    name: form.download_client.name,
                    host: form.iplayarr.host as string,
                    port: form.iplayarr.port as number,
                    useSSL: form.iplayarr.useSSL,
                    // Sonarr/Radarr's "URL Base" has no leading slash
                    urlBase: getBasePath().replace(/^\//, '') || undefined,
                    apiKey: API_KEY,
                    tags: form.tags ?? [],
                };

                try {
                    const id = await arrFacade.upsertDownloadClient(
                        createDownloadClientForm,
                        form,
                        allowCreate
                    );
                    form.download_client.id = id;
                } catch (err: any) {
                    throw {
                        message: err.message,
                        type: 'download_client', // Add the type
                    };
                }
            }
            return form;
        },
    [AppFeature.INDEXER]: async (form: App, allowCreate: boolean = true): Promise<App> => {
            const API_KEY: string = (await configService.getParameter(IplayarrParameter.API_KEY)) as string;

            if (form.download_client?.id && form.indexer?.name) {
                requireApiKey(API_KEY, 'indexer');
                const useSSL: boolean =
                    typeof form.iplayarr.useSSL === 'boolean' ? form.iplayarr.useSSL : form.iplayarr.useSSL === 'true';
                const createIndexerForm: CreateIndexerForm = {
                    appId: form.id,
                    name: form.indexer.name,
                    downloadClientId: form.download_client.id,
                    url: `http${useSSL ? 's' : ''}://${form.iplayarr.host}:${form.iplayarr.port}`,
                    // The indexer's API path, which is where iPlayarr's URL base has to go
                    urlBase: getBasePath() ? `${getBasePath()}/api` : undefined,
                    apiKey: API_KEY,
                    categories: appCategories[form.type],
                    priority: form.indexer.priority,
                    tags: form.tags ?? [],
                };

                try {
                    const id = await arrFacade.upsertIndexer(createIndexerForm, form, allowCreate);
                    form.indexer.id = id;
                } catch (err: any) {
                    throw {
                        message: err.message,
                        type: 'indexer', // Add the type
                    };
                }
            }
            return form;
        },
        [AppFeature.CALLBACK]: async (form: App): Promise<App> => {
            return form;
        },
        [AppFeature.API_KEY]: async (form: App): Promise<App> => {
            return form;
        },
        [AppFeature.USERNAME_PASSWORD]: async (form: App): Promise<App> => {
            return form;
        },
        [AppFeature.PRIORITY]: async (form: App): Promise<App> => {
            return form;
        },
        [AppFeature.LINK]: async (form: App): Promise<App> => {
            return form;
        },
        [AppFeature.TAGS]: async (form: App): Promise<App> => {
            return form;
        },
    };

export default appService;
