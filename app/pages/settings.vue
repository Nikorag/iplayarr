<template>
    <SettingsPageToolbar
        :save-enabled="saveEnabled"
        :saving="saving"
        :advanced-enabled="showAdvanced"
        :icons="['save', 'advanced']"
        @save="saveConfig"
        @toggle-advanced="toggleAdvanced"
    />
    <div v-if="loadError" class="inner-content">
        <InfoBar clazz="danger">
            <p class="load-error">Unable to load settings: {{ loadError }}</p>
            <button type="button" class="clickable" @click="loadSettings">
                <font-awesome-icon :icon="['fas', 'rotate']" /> Try again
            </button>
        </InfoBar>
    </div>
    <div v-else-if="loaded" class="inner-content">
        <InfoBar v-if="errorCount" clazz="danger" role="alert">
            {{ errorCount }} {{ errorCount === 1 ? 'setting needs' : 'settings need' }} attention before this can be
            saved.
        </InfoBar>
        <legend>iPlayarr</legend>
        <TextInput
            v-model="config.API_KEY"
            name="Api Key"
            tooltip="API Key for access from *arr apps."
            :error="validationErrors.config?.API_KEY"
            secret
            copyable
            icon-button="rotate"
            button-tooltip="Generate a new API key"
            @action="generateApiKey"
        />
        <TextInput
            v-model="config.DOWNLOAD_DIR"
            name="Download Directory"
            tooltip="Directory for in-progress Downloads."
            :error="validationErrors.config?.DOWNLOAD_DIR"
        />
        <TextInput
            v-model="config.COMPLETE_DIR"
            name="Complete Directory"
            tooltip="Directory for completed Downloads."
            :error="validationErrors.config?.COMPLETE_DIR"
        />
        <TextInput
            v-model="config.ACTIVE_LIMIT"
            name="Download Limit"
            tooltip="The number of simultaneous downloads."
            type-override="number"
            :error="validationErrors.config?.ACTIVE_LIMIT"
        />
        <SelectInput
            v-model="config.VIDEO_QUALITY"
            name="Video Quality"
            tooltip="Maximum video quality (Where available)"
            :error="validationErrors.config?.VIDEO_QUALITY"
            :options="qualityProfiles"
        />
        <SelectInput
            v-model="config.NATIVE_SEARCH"
            name="Native Search"
            tooltip="Native search (experimental) allows searching beyond 30 days"
            :error="validationErrors.config?.NATIVE_SEARCH"
            :options="trueOrFalse"
        />

        <template v-if="showAdvanced">
            <TextInput
                v-model="config.REFRESH_SCHEDULE"
                :advanced="true"
                name="Refresh Schedule"
                tooltip="Cron Expression for schedule refresh."
                :error="validationErrors.config?.REFRESH_SCHEDULE"
            />
            <TextInput
                v-model="config.RSS_FEED_HOURS"
                :advanced="true"
                type-override="number"
                name="Hours in RSS Feed"
                tooltip="RSS feed includes content from the past N hours."
                :error="validationErrors.config?.RSS_FEED_HOURS"
            />
            <TextInput
                v-model="config.TV_FILENAME_TEMPLATE"
                :advanced="true"
                name="TV Filename Template"
                tooltip="Template for TV Filenames, {title, synonym, season, episode, episodeTitle, quality}."
                :error="validationErrors.config?.TV_FILENAME_TEMPLATE"
            />
            <TextInput
                v-model="config.MOVIE_FILENAME_TEMPLATE"
                :advanced="true"
                name="Movie Filename Template"
                tooltip="Template for Movie Filenames, {title, synonym, quality}."
                :error="validationErrors.config?.MOVIE_FILENAME_TEMPLATE"
            />
            <TextInput
                v-model="config.ADDITIONAL_IPLAYER_DOWNLOAD_PARAMS"
                :advanced="true"
                name="Additional Download Parameters"
                tooltip="Extra parameters to pass to get_iplayer for download"
                :error="validationErrors.config?.ADDITIONAL_IPLAYER_DOWNLOAD_PARAMS"
            />
            <SelectInput
                v-model="config.ARCHIVE_ENABLED"
                :advanced="true"
                name="Archive Downloads?"
                tooltip="Archive Downloads for record-keeping"
                :error="validationErrors.config?.ARCHIVE_ENABLED"
                :options="trueOrFalse"
            />
            <SelectInput
                v-model="config.DOWNLOAD_CLIENT"
                :advanced="true"
                name="Download Client?"
                tooltip="Which Download Client to use"
                :error="validationErrors.config?.DOWNLOAD_CLIENT"
                :options="downloadClients"
            />

            <SelectInput
                v-model="config.OUTPUT_FORMAT"
                :advanced="true"
                name="Output Format?"
                tooltip="Which Output Format to use"
                :error="validationErrors.config?.OUTPUT_FORMAT"
                :options="outputFormats"
            />

            <InfoBar>
                Looking for NZB Passthrough? Check the <RouterLink to="/apps"> Apps </RouterLink> section
            </InfoBar>
        </template>

        <legend class="sub">Live TV (Jellyfin)</legend>
        <SelectInput
            v-model="config.LIVE_TV_ENABLED"
            :advanced="false"
            name="Live TV Enabled?"
            tooltip="Serve the BBC channels as an M3U playlist and XMLTV guide for Jellyfin Live TV."
            :error="validationErrors.config?.LIVE_TV_ENABLED"
            :options="trueOrFalse"
        />
        <template v-if="config.LIVE_TV_ENABLED == 'true'">
            <SelectInput
                v-model="config.LIVE_TV_MODE"
                :advanced="false"
                name="Stream Delivery"
                tooltip="Redirect sends Jellyfin straight to the BBC. Proxy relays the stream through iPlayarr."
                :error="validationErrors.config?.LIVE_TV_MODE"
                :options="liveTvModes"
            />
            <InfoBar v-if="!config.API_KEY">Set an API Key and save to get your Live TV URLs.</InfoBar>
            <InfoBar v-else>
                In Jellyfin, add an <strong>M3U Tuner</strong> using <strong>{{ liveTvUrl('playlist.m3u') }}</strong>
                and an <strong>XMLTV</strong> guide using <strong>{{ liveTvUrl('guide.xml') }}</strong>. Add
                <strong>?mode=redirect</strong> or <strong>?mode=proxy</strong> to the playlist URL to override the
                delivery setting for that tuner. Save any changes first.
            </InfoBar>
        </template>

        <legend class="sub">VOD Sources</legend>
        <SelectInput
            v-model="config.VOD_ENABLED"
            :advanced="false"
            name="Enable VOD Sources"
            tooltip="Search and download from your own M3U playlists and Xtream Codes accounts, in iPlayarr, Sonarr and Radarr. Off by default: while off, none of this is shown or active."
            :error="validationErrors.config?.VOD_ENABLED"
            :options="trueOrFalse"
        />
        <template v-if="config.VOD_ENABLED == 'true'">
        <SelectInput
            v-model="config.VOD_DOWNLOAD_MODE"
            name="VOD Download Mode"
            tooltip="How downloads from your media sources are handled."
            :error="validationErrors.config?.VOD_DOWNLOAD_MODE"
            :options="vodModes"
        />
        <InfoBar>
            <strong>FFmpeg</strong> downloads and saves the original video (stream copy, no re-encoding). It needs ffmpeg and
            enough disk space. <strong>STRM</strong> creates a tiny <code>.strm</code> file pointing at the provider.
            Nothing is downloaded, so playback depends on the provider staying available and the link remaining valid.
        </InfoBar>
        <TextInput
            v-if="config.VOD_DOWNLOAD_MODE != 'strm'"
            v-model="config.FFMPEG_EXEC"
            name="FFmpeg Executable"
            tooltip="Path to ffmpeg, or just 'ffmpeg' if it is on the PATH."
            :error="validationErrors.config?.FFMPEG_EXEC"
        />
        <template v-if="config.VOD_DOWNLOAD_MODE == 'strm'">
            <SelectInput
                v-model="config.VOD_STRM_URL"
                name="STRM Link Type"
                tooltip="Direct links go straight to the provider and contain the provider's credentials. Managed links go through iPlayarr, which finds the provider's current URL when played, so iPlayarr must stay reachable."
                :error="validationErrors.config?.VOD_STRM_URL"
                :options="strmUrlModes"
            />
            <TextInput
                v-if="config.VOD_STRM_URL == 'managed'"
                v-model="config.VOD_PLAYBACK_BASE_URL"
                name="iPlayarr Address For Players"
                tooltip="The address your media player uses to reach iPlayarr, e.g. http://192.168.1.10:4404"
                :error="validationErrors.config?.VOD_PLAYBACK_BASE_URL"
            />
        </template>
        <TextInput
            v-model="config.VOD_SYNC_SCHEDULE"
            name="Sync Schedule"
            tooltip="Cron expression for synchronising source catalogues."
            :error="validationErrors.config?.VOD_SYNC_SCHEDULE"
        />
        <TextInput
            v-model="config.VOD_SYNC_CONCURRENCY"
            name="Concurrent Syncs"
            tooltip="How many sources are synchronised at once (1-8)."
            type-override="number"
            :error="validationErrors.config?.VOD_SYNC_CONCURRENCY"
        />
        <TextInput
            v-model="config.VOD_MAX_ITEMS_PER_SOURCE"
            name="Item Limit Per Source"
            tooltip="Stop reading a source after this many items (1,000-2,000,000)."
            type-override="number"
            :error="validationErrors.config?.VOD_MAX_ITEMS_PER_SOURCE"
        />
        <SelectInput
            v-model="config.VOD_DEFAULT_QUALITY"
            name="Default Quality"
            tooltip="Resolution reported to Sonarr and Radarr for VOD items whose quality can't be detected. Without one they are treated as WEBDL-480p."
            :error="validationErrors.config?.VOD_DEFAULT_QUALITY"
            :options="vodQualities"
        />
        <SelectInput
            v-model="config.VOD_ALLOW_PRIVATE_NETWORKS"
            name="Allow Private Networks"
            tooltip="Allow media and redirect URLs on private networks. The address you enter for a source itself is always allowed."
            :error="validationErrors.config?.VOD_ALLOW_PRIVATE_NETWORKS"
            :options="trueOrFalse"
        />
        </template>

        <legend class="sub">Authentication</legend>
        <SelectInput
                v-model="config.AUTH_TYPE"
                :advanced="false"
                name="Authentication Enabled?"
                tooltip="Enable Authentication for iPlayarr."
                :error="validationErrors.config?.AUTH_TYPE"
                :options="authTypes"
            />
        <template v-if="config.AUTH_TYPE == 'form'">
            <TextInput
                v-model="config.AUTH_USERNAME"
                name="Username"
                tooltip="The Login Username."
                :error="validationErrors.config?.AUTH_USERNAME"
            />
            <TextInput
                v-model="config.AUTH_PASSWORD"
                name="Password"
                tooltip="The Login Password."
                type-override="password"
                :error="validationErrors.config?.AUTH_PASSWORD"
            />
        </template>
        <template v-if="config.AUTH_TYPE == 'oidc'">
            <InfoBar>
                OIDC Callback URL must be set to: <strong>{{ config.OIDC_CALLBACK_HOST }}{{ basePath }}/auth/oidc/callback</strong>
            </InfoBar>
            <TextInput
                v-model="config.OIDC_CONFIG_URL"
                name="OIDC Configuration URL"
                tooltip="The OIDC Configuration URL."
                :error="validationErrors.config?.OIDC_CONFIG_URL"
            />
            <TextInput
                v-model="config.OIDC_CALLBACK_HOST"
                name="OIDC Callback Host"
                :tooltip="oidcCallbackTooltip"
                :error="validationErrors.config?.OIDC_CALLBACK_HOST"
            />
            <TextInput
                v-model="config.OIDC_CLIENT_ID"
                name="OIDC Client ID"
                tooltip="The OIDC Client ID."
                :error="validationErrors.config?.OIDC_CLIENT_ID"
            />
            <TextInput
                v-model="config.OIDC_CLIENT_SECRET"
                name="OIDC Client Secret"
                tooltip="The OIDC Client Secret."
                type-override="password"
                :error="validationErrors.config?.OIDC_CLIENT_SECRET"
            />
            <TextInput
                v-model="config.OIDC_ALLOWED_EMAILS"
                name="OIDC Allowed Emails"
                tooltip="Comma-separated list of allowed email addresses."
                :error="validationErrors.config?.OIDC_ALLOWED_EMAILS"
            />
            <div class="button-container">
                <button class="test-button" @click="testOIDC">
                    <span v-if="!oidcTested"> Test OIDC </span>
                    <span v-else><font-awesome-icon class="test-success" :icon="['fas', 'check']" /></span>
                </button>
            </div>
        </template>
        <template v-if="config.VOD_ENABLED == 'true'">
            <SourcesManager v-if="globalSettings.VOD_ENABLED == 'true'" />
            <InfoBar v-else>Save your settings to start adding media sources.</InfoBar>
        </template>
    </div>
    <LoadingIndicator v-if="!loaded && !loadError" />
</template>

<script setup>
import { v4 } from 'uuid';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useModal } from 'vue-final-modal';
import { onBeforeRouteLeave } from 'vue-router';

import SelectInput from '@/components/common/form/SelectInput.vue';
import TextInput from '@/components/common/form/TextInput.vue';
import InfoBar from '@/components/common/InfoBar.vue';
import LoadingIndicator from '@/components/common/LoadingIndicator.vue';
import SettingsPageToolbar from '@/components/common/SettingsPageToolbar.vue';
import UpdateAppDialog from '@/components/modals/UpdateAppDialog.vue';
import SourcesManager from '@/components/vod/SourcesManager.vue';
import dialogService from '@/lib/dialogService';
import { ipFetch } from '@/lib/ipFetch';
import toastService from '@/lib/toastService';
import { getBasePath, getHost } from '@/lib/utils';

const loaded = ref(false);
const loadError = ref('');
const saving = ref(false);
let originalApiKey = undefined;

const config = ref({});
const configChanges = ref(false);
const ADVANCED_KEY = 'iplayarr.settings.showAdvanced';
const showAdvanced = ref(readAdvancedPreference());
const refreshGlobalSettings = inject('refreshGlobalSettings');
const globalSettings = inject('globalSettings');

const validationErrors = ref({
    config: {},
});

const qualityProfiles = ref([]);
const trueOrFalse = ref([
    { key: 'true', value: 'Enabled' },
    { key: 'false', value: 'Disabled' },
]);

const liveTvModes = ref([
    { key: 'redirect', value: 'Redirect (Jellyfin connects to the BBC)' },
    { key: 'proxy', value: 'Proxy (via iPlayarr)' },
]);

const basePath = getBasePath();

const liveTvUrl = (file) => `${window.location.origin}${getBasePath()}/tv/${config.value.API_KEY}/${file}`;

const vodModes = ref([
    { key: 'ffmpeg', value: 'FFmpeg (download the video)' },
    { key: 'strm', value: 'STRM (create a link file)' },
]);

const vodQualities = ref([
    { key: '2160p', value: '2160p (4K)' },
    { key: '1080p', value: '1080p' },
    { key: '720p', value: '720p' },
    { key: '480p', value: '480p' },
]);

const strmUrlModes = ref([
    { key: 'direct', value: 'Direct (to the provider)' },
    { key: 'managed', value: 'Managed (via iPlayarr)' },
]);

const authTypes = ref([
    { key: 'form', value: 'Form' },
    { key: 'oidc', value: 'OpenID Connect (OIDC)' },
    { key: 'none', value: 'No Authentication' },
]);

const downloadClients = ref([
    { key: 'GET_IPLAYER', value: 'get_iplayer' },
    { key: 'YTDLP', value: 'yt-dlp (Experimental)' },
]);

const outputFormats = ref([
    { key: 'mp4', value: 'MP4' },
    { key: 'mkv', value: 'MKV' },
]);

const saveEnabled = computed(() => {
    return configChanges.value;
});

const errorCount = computed(() => Object.keys(validationErrors.value.config ?? {}).length);

function readAdvancedPreference() {
    try {
        return localStorage.getItem('iplayarr.settings.showAdvanced') === 'true';
    } catch {
        // Storage can be unavailable (private browsing), the default is fine
        return false;
    }
}

const oidcCallbackTooltip = computed(() => {
    return `${window.location.protocol}//${window.location.host}`;
});

const oidcTested = ref(false);
let oidcChannel;

let stopWatchingConfig;

const loadSettings = async () => {
    loadError.value = '';
    try {
        const [configResponse, qpResponse] = await Promise.all([
            ipFetch('json-api/config'),
            ipFetch('json-api/config/qualityProfiles'),
        ]);
        if (!configResponse.ok || !qpResponse.ok) {
            throw new Error(configResponse.data?.message || qpResponse.data?.message || 'The server returned an error');
        }

        stopWatchingConfig?.();
        config.value = configResponse.data;
        originalApiKey = configResponse.data.API_KEY;
        qualityProfiles.value = qpResponse.data.map(({ id, name, quality }) => ({
            key: id,
            value: `${name} (${quality})`,
        }));
        configChanges.value = false;
        loaded.value = true;

        // Only start tracking edits once the loaded values are in place
        await nextTick();
        stopWatchingConfig = watch(
            config,
            () => {
                configChanges.value = true;
                oidcTested.value = false;
            },
            { deep: true }
        );
    } catch (err) {
        loadError.value = err.message || 'The server could not be reached';
    }
};

const onBeforeUnload = (event) => {
    if (saveEnabled.value) {
        // Browsers show their own generic "leave site?" prompt
        event.preventDefault();
        event.returnValue = '';
    }
};

const onKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (saveEnabled.value && !saving.value) {
            saveConfig();
        }
    }
};

onMounted(async () => {
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('keydown', onKeydown);

    await loadSettings();
    if (window.location.hash === '#media-sources') {
        await nextTick();
        document.getElementById('media-sources')?.scrollIntoView();
    }

    oidcChannel = new BroadcastChannel('oidc-test');
    oidcChannel.onmessage = (event) => {
        if (event.data && event.data.type === 'oidc-test-result') {
            oidcTested.value = event.data.success;
            dialogService.alert(
                'OIDC Test Result',
                event.data.success ? `OIDC test succeeded for ${event.data.email}!` : `OIDC test failed: ${event.data.error || 'Unknown error'}`
            );
        }
    };
});

onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('keydown', onKeydown);
    stopWatchingConfig?.();
    oidcChannel?.close();
});

const scrollToFirstError = async () => {
    await nextTick();
    document.querySelector('.has-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

const saveConfig = async () => {
    if (saving.value || !configChanges.value) {
        return;
    }
    if (config.value.AUTH_TYPE == 'oidc' && !oidcTested.value) {
        if (
            !(await dialogService.confirm(
                'OIDC Not Tested',
                'You have not tested your OIDC configuration. Are you sure you want to save without testing?'
            ))
        ) {
            return;
        }
    }

    saving.value = true;
    try {
        validationErrors.value.config = {};

        const configResponse = await ipFetch('json-api/config', 'PUT', config.value);

        if (!configResponse.ok) {
            validationErrors.value.config = configResponse.data?.invalid_fields ?? {};
            if (errorCount.value) {
                await scrollToFirstError();
            } else {
                // Not a field validation problem, so there is nothing inline to point at
                toastService.error(configResponse.data?.message || 'Settings could not be saved');
            }
            return;
        }

        configChanges.value = false;
        toastService.success('Settings saved');
        refreshGlobalSettings();
    } catch (err) {
        toastService.error(`Settings could not be saved: ${err.message || 'the server could not be reached'}`);
        return;
    } finally {
        saving.value = false;
    }

    if (config.value.API_KEY != originalApiKey) {
        originalApiKey = config.value.API_KEY;
        if (
            await dialogService.confirm('API Key Changed', 'Api Key Changed, do you want to update any relevant apps?')
        ) {
            const formModal = useModal({
                component: UpdateAppDialog,
                attrs: {
                    onClose: () => {
                        formModal.close();
                    },
                },
            });
            formModal.open();
        }
    }
};

const toggleAdvanced = () => {
    showAdvanced.value = !showAdvanced.value;
    try {
        localStorage.setItem(ADVANCED_KEY, String(showAdvanced.value));
    } catch {
        // Not being able to remember the choice isn't worth surfacing
    }
};

const generateApiKey = async () => {
    if (
        await dialogService.confirm(
            'Regenerate API Key',
            'Are you sure you want to regenerate the API Key?',
            'API Key will not change until settings are saved',
            { confirmLabel: 'Regenerate' }
        )
    ) {
        config.value.API_KEY = v4();
    }
};

onBeforeRouteLeave(async () => {
    if (saveEnabled.value) {
        // Returning false cancels the navigation
        return await dialogService.confirm(
            'Unsaved Changes',
            'You have unsaved changes. If you leave this page they will be lost.'
        );
    }
    return true;
});

const testOIDC = () => {
    // Create a form element
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = `${getHost()}/auth/oidc/test`; // Change to your actual endpoint
    form.target = '_blank';

    // Add OIDC config fields as hidden inputs
    [
        'OIDC_CONFIG_URL',
        'OIDC_CALLBACK_HOST',
        'OIDC_CLIENT_ID',
        'OIDC_CLIENT_SECRET',
        'OIDC_ALLOWED_EMAILS'
    ].forEach(key => {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = key;
        input.value = config.value[key] || '';
        form.appendChild(input);
    });

    document.body.appendChild(form);

    // Use requestSubmit if available, fallback to submit
    form.submit();

    // Remove the form after a short delay to ensure the request is sent
    setTimeout(() => {
        document.body.removeChild(form);
    }, 1000);
};
</script>

<style lang="less">
.load-error {
    margin: 0 0 12px;
}

.button-container {
    justify-content: flex-end;
    text-align: right;
    max-width: 650px;

    button {
        background-color: @settings-button-background-color;
        border: 1px solid @settings-button-border-color;
        padding: 6px 16px;
        font-size: 14px;
        color: @primary-text-color;
        border-radius: 4px;

        &:hover:not(:disabled) {
            border-color: @settings-button-hover-border-color;
            background-color: @settings-button-hover-background-color;
        }

        .test-success {
            color: @success-color;
        }

        .test-pending {
            animation: spin 1.25s linear infinite;
        }

        &.test-button {
            min-width: 115px;
        }
    }
}
</style>
