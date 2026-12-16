<template>
    <SettingsPageToolbar v-if="item && item.mediaType === 'movie'" :icons="['download']" @download="downloadFilm" />
    <div class="inner-content vod-detail">
        <LoadingIndicator v-if="loading" />
        <InfoBar v-else-if="error" clazz="danger">{{ error }}</InfoBar>
        <template v-else-if="item">
            <RouterLink to="/vod" class="back"><font-awesome-icon :icon="['fas', 'arrow-left']" /> Back to Discover</RouterLink>
            <div class="hero">
                <div class="poster">
                    <img v-if="item.posterUrl" :src="item.posterUrl" :alt="`Poster for ${item.title}`" referrerpolicy="no-referrer" />
                    <font-awesome-icon v-else :icon="['fas', 'film']" class="noposter" />
                </div>
                <div class="info">
                    <h1>{{ item.title }}<span v-if="item.year" class="year"> ({{ item.year }})</span></h1>
                    <h2 v-if="item.originalTitle && item.originalTitle !== item.title">{{ item.originalTitle }}</h2>
                    <div class="facts">
                        <span :class="['pill', item.mediaType === 'series' ? 'TV' : 'MOVIE']">{{ mediaLabel(item.mediaType) }}</span>
                        <span v-if="item.durationSecs"><font-awesome-icon :icon="['fas', 'clock']" /> {{ formatDuration(item.durationSecs) }}</span>
                        <span v-if="item.rating"><font-awesome-icon :icon="['fas', 'star']" /> {{ Number(item.rating).toFixed(1) }}/10</span>
                        <span v-for="g in item.genres" :key="g" class="pill grey">{{ g }}</span>
                    </div>
                    <p class="synopsis">{{ item.description || 'No synopsis available.' }}</p>
                </div>
            </div>

            <legend class="sub">Sources</legend>
            <ul class="source-list" role="radiogroup" aria-label="Source to use">
                <li v-for="s in item.sources" :key="s.sourceItemId" :class="{ disabled: !usable(s) }">
                    <label>
                        <input v-model="selectedId" type="radio" name="source" :value="s.sourceItemId" :disabled="!usable(s)" />
                        <span class="source-name">{{ s.sourceName }}</span>
                        <span class="pill primary">{{ sourceTypeLabel(s.sourceType) }}</span>
                        <span v-if="s.categoryName" class="category">{{ s.categoryName }}</span>
                        <span :class="['pill', usable(s) ? 'success' : 'error']">{{ statusOf(s) }}</span>
                        <span v-if="s.sourceItemId === item.preferredSourceItemId && usable(s)" class="category">(default)</span>
                    </label>
                </li>
            </ul>
            <InfoBar v-if="!selected">No source currently offers this title, so it cannot be downloaded.</InfoBar>

            <InfoBar>
                <template v-if="mode === 'strm'">
                    <strong>STRM mode:</strong> creates a small <code>.strm</code> link file. Nothing is downloaded; playback depends on the provider staying available.
                </template>
                <template v-else>
                    <strong>FFmpeg mode:</strong> saves the video file to your completed directory without re-encoding.
                </template>
                Change this in <RouterLink to="/settings">Settings</RouterLink>.
            </InfoBar>

            <template v-if="item.mediaType === 'movie'">
                <button type="button" class="action clickable" :disabled="!selected || busy" @click="downloadFilm">
                    <font-awesome-icon :icon="['fas', mode === 'strm' ? 'link' : 'cloud-download']" /> {{ actionLabel }}
                </button>
            </template>
            <template v-else-if="selected">
                <legend class="sub">Episodes</legend>
                <LoadingIndicator v-if="episodesLoading" />
                <p v-else-if="!episodes.length">The source has not provided any episodes.</p>
                <template v-else>
                    <div class="season-bar">
                        <select v-model="season" aria-label="Season">
                            <option v-for="n in seasons" :key="n" :value="n">Season {{ n }}</option>
                        </select>
                        <button type="button" class="action clickable" :disabled="busy" @click="downloadSeason">
                            {{ mode === 'strm' ? 'Save season' : 'Download season' }}
                        </button>
                    </div>
                    <ul class="episodes">
                        <li v-for="e in seasonEpisodes" :key="e.id">
                            <span class="ep-num">{{ e.episode }}</span>
                            <span class="ep-title">
                                {{ e.title || `Episode ${e.episode}` }}
                                <small v-if="e.durationSecs">{{ formatDuration(e.durationSecs) }}</small>
                                <small v-if="e.description" class="ep-desc">{{ e.description }}</small>
                            </span>
                            <button type="button" class="clickable ep-btn" :disabled="busy" :aria-label="`${actionLabel} episode ${e.episode}`" @click="downloadEpisode(e)">
                                <font-awesome-icon :icon="['fas', mode === 'strm' ? 'link' : 'cloud-download']" />
                            </button>
                        </li>
                    </ul>
                </template>
            </template>
        </template>
    </div>
</template>

<script setup>
import { computed, inject, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import InfoBar from '@/components/common/InfoBar.vue';
import LoadingIndicator from '@/components/common/LoadingIndicator.vue';
import SettingsPageToolbar from '@/components/common/SettingsPageToolbar.vue';
import dialogService from '@/lib/dialogService';
import { ipFetch } from '@/lib/ipFetch';
import toastService from '@/lib/toastService';
import { useVodGate } from '@/lib/useVodGate';
import { formatDuration, mediaLabel, sourceTypeLabel } from '@/lib/vod';

useVodGate();
const route = useRoute();
const router = useRouter();
const globalSettings = inject('globalSettings');

const item = ref(null);
const loading = ref(true);
const error = ref('');
const selectedId = ref('');
const episodes = ref([]);
const episodesLoading = ref(false);
const season = ref(1);
const busy = ref(false);
const fetchedMode = ref(undefined);

const mode = computed(() => (fetchedMode.value ?? globalSettings?.value?.VOD_DOWNLOAD_MODE) === 'strm' ? 'strm' : 'ffmpeg');
const actionLabel = computed(() => (mode.value === 'strm' ? 'Save as STRM' : 'Download'));
const usable = (s) => s.available && s.sourceEnabled;
const statusOf = (s) => (!s.sourceEnabled ? 'Source disabled' : s.available ? 'Available' : 'No longer offered');
const selected = computed(() => item.value?.sources.find((s) => s.sourceItemId === selectedId.value && usable(s)));
const seasons = computed(() => [...new Set(episodes.value.map((e) => e.season))].sort((a, b) => a - b));
const seasonEpisodes = computed(() => episodes.value.filter((e) => e.season === season.value));

const loadEpisodes = async () => {
    episodes.value = [];
    if (item.value?.mediaType !== 'series' || !selected.value) {
        return;
    }
    episodesLoading.value = true;
    const response = await ipFetch(`json-api/vod/source-items/${selectedId.value}/episodes`);
    episodes.value = response.ok ? response.data : [];
    season.value = seasons.value[0] ?? 1;
    episodesLoading.value = false;
};

watch(selectedId, loadEpisodes);

onMounted(async () => {
    const response = await ipFetch(`json-api/vod/items/${route.params.id}`);
    if (!response.ok) {
        error.value = response.status === 404 || response.data?.error ? response.data?.message || 'Not found' : 'Could not load this title';
        loading.value = false;
        return;
    }
    item.value = response.data;
    selectedId.value = response.data.preferredSourceItemId ?? '';
    loading.value = false;
    if (!globalSettings?.value?.VOD_DOWNLOAD_MODE) {
        const config = await ipFetch('json-api/config');
        fetchedMode.value = config.ok ? config.data.VOD_DOWNLOAD_MODE : undefined;
    }
    await loadEpisodes();
});

// Returns true when queued
const queue = async (episodeId) => {
    const response = await ipFetch('json-api/vod/download', 'POST', { sourceItemId: selectedId.value, episodeId });
    if (!response.ok) {
        toastService.error(response.data?.message || 'Could not queue this download');
        return false;
    }
    return true;
};

const offerQueue = async (text) => {
    toastService.success(text);
    if (await dialogService.confirm('Queued', `${text} View the queue now?`)) {
        router.push('/queue');
    }
};

const downloadFilm = async () => {
    if (!selected.value || busy.value) {
        return;
    }
    busy.value = true;
    if (await queue()) {
        await offerQueue(mode.value === 'strm' ? 'STRM file queued.' : 'Download queued.');
    }
    busy.value = false;
};

const downloadEpisode = async (episode) => {
    busy.value = true;
    if (await queue(episode.id)) {
        toastService.success(`Episode ${episode.episode} queued`);
    }
    busy.value = false;
};

const downloadSeason = async () => {
    busy.value = true;
    let count = 0;
    for (const e of seasonEpisodes.value) {
        if (await queue(e.id)) {
            count++;
        }
    }
    busy.value = false;
    if (count) {
        await offerQueue(`${count} episode${count === 1 ? '' : 's'} queued.`);
    }
};
</script>

<style lang="less" scoped>
.back {
    display: inline-block;
    margin-bottom: 1rem;
    color: @subtle-text-color;
}

.hero {
    display: flex;
    gap: 24px;
    margin-bottom: 1.5rem;

    .poster {
        flex: 0 0 200px;
        aspect-ratio: 2 / 3;
        background-color: @toolbar-background-color;
        display: flex;
        align-items: center;
        justify-content: center;

        img {
            width: 100%;
            height: 100%;
            object-fit: cover;
        }

        .noposter {
            font-size: 48px;
            color: @grey-pill-background-color;
        }
    }

    .info {
        h1 {
            margin: 0 0 4px;
            font-size: 28px;

            .year {
                color: @subtle-text-color;
                font-weight: normal;
            }
        }

        h2 {
            margin: 0 0 8px;
            font-size: 16px;
            font-weight: normal;
            color: @subtle-text-color;
        }

        .facts {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            align-items: center;
            margin: 8px 0 12px;
            color: @table-text-color;
        }

        .synopsis {
            max-width: 700px;
            line-height: 1.5;
            color: @table-text-color;
        }
    }
}

@media (max-width: @mobile-breakpoint) {
    .hero {
        flex-direction: column;

        .poster {
            flex-basis: auto;
            max-width: 200px;
        }
    }
}

.source-list {
    list-style: none;
    padding: 0;
    margin: 0 0 1rem;

    li {
        padding: 8px 4px;
        border-bottom: 1px solid @table-border-color;

        &.disabled {
            opacity: 0.5;
        }

        label {
            display: flex;
            gap: 10px;
            align-items: center;
            flex-wrap: wrap;
            cursor: pointer;
        }

        .source-name {
            font-weight: 500;
        }

        .category {
            color: @subtle-text-color;
            font-size: 13px;
        }
    }
}

.action,
.ep-btn {
    background-color: @settings-button-background-color;
    border: 1px solid @settings-button-border-color;
    color: @primary-text-color;
    border-radius: 4px;
    padding: 8px 18px;
    font-size: 14px;

    &:hover:not(:disabled) {
        background-color: @settings-button-hover-background-color;
        border-color: @settings-button-hover-border-color;
    }

    &:disabled {
        opacity: 0.5;
    }
}

.season-bar {
    display: flex;
    gap: 12px;
    margin-bottom: 1rem;

    select {
        background-color: @input-background-color;
        color: @input-text-color;
        border: 1px solid @settings-button-border-color;
        border-radius: 4px;
        padding: 6px 8px;
    }
}

.episodes {
    list-style: none;
    padding: 0;
    margin: 0;

    li {
        display: flex;
        gap: 12px;
        align-items: center;
        padding: 8px 4px;
        border-top: 1px solid @table-border-color;
    }

    .ep-num {
        flex: 0 0 32px;
        color: @subtle-text-color;
    }

    .ep-title {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 2px;

        small {
            color: @subtle-text-color;
        }

        .ep-desc {
            max-width: 700px;
        }
    }

    .ep-btn {
        padding: 6px 12px;
    }
}
</style>
