<template>
    <div class="inner-content vod-page">
        <legend>Discover</legend>
        <div class="vod-filters" role="search">
            <input
                v-model="form.q"
                type="search"
                class="vod-search"
                placeholder="Search films and series"
                aria-label="Search films and series"
                @input="onSearchInput"
            />
            <select v-model="form.type" aria-label="Media type" @change="apply">
                <option value="">All types</option>
                <option value="movie">Films</option>
                <option value="series">Series</option>
            </select>
            <select v-model="form.source" aria-label="Source" @change="apply">
                <option value="">All sources</option>
                <option v-for="s in facets.sources" :key="s.id" :value="s.id">{{ s.name }} ({{ s.count }})</option>
            </select>
            <select v-model="form.sourceType" aria-label="Source type" @change="apply">
                <option value="">Any source type</option>
                <option value="m3u">M3U playlist</option>
                <option value="xtream">Xtream Codes</option>
            </select>
            <select v-model="form.category" aria-label="Category" @change="apply">
                <option value="">All categories</option>
                <option v-for="c in facets.categories" :key="c.name" :value="c.name">{{ c.name }} ({{ c.count }})</option>
            </select>
            <select v-model="form.genre" aria-label="Genre" @change="apply">
                <option value="">All genres</option>
                <option v-for="g in facets.genres" :key="g" :value="g">{{ g }}</option>
            </select>
            <input v-model="form.yearFrom" type="number" class="vod-year" placeholder="Year from" aria-label="Year from" @change="apply" />
            <input v-model="form.yearTo" type="number" class="vod-year" placeholder="Year to" aria-label="Year to" @change="apply" />
            <select v-model="form.sort" aria-label="Sort" @change="apply">
                <option value="">Best match</option>
                <option value="title">Title A-Z</option>
                <option value="title_desc">Title Z-A</option>
                <option value="year_desc">Newest release</option>
                <option value="year_asc">Oldest release</option>
                <option value="rating_desc">Highest rated</option>
                <option value="recent">Recently added</option>
            </select>
            <button v-if="hasFilters" type="button" class="clickable vod-clear" @click="clearFilters">Clear filters</button>
        </div>

        <LoadingIndicator v-if="loading" />
        <template v-else>
            <InfoBar v-if="error" clazz="danger">{{ error }}</InfoBar>
            <InfoBar v-else-if="noSources">
                No media sources are configured yet. Add an M3U playlist or Xtream Codes account in
                <RouterLink to="/settings#media-sources">Settings</RouterLink>.
            </InfoBar>
            <InfoBar v-else-if="results.total === 0 && !hasFilters">
                Your sources have no catalogue yet. Use <strong>Sync now</strong> on a source in
                <RouterLink to="/settings#media-sources">Settings</RouterLink>, or check the sources are enabled.
            </InfoBar>
            <div v-else-if="results.total === 0" class="vod-empty">
                <p>Nothing matches your search.</p>
                <button type="button" class="clickable vod-clear" @click="clearFilters">Clear filters</button>
            </div>
            <template v-else>
                <p class="vod-count">{{ results.total }} {{ results.total === 1 ? 'result' : 'results' }}</p>
                <div class="vod-grid">
                    <RouterLink v-for="item in results.items" :key="item.id" :to="`/vod/${item.id}`" class="vod-card">
                        <div class="vod-poster">
                            <img v-if="item.posterUrl" :src="item.posterUrl" :alt="`Poster for ${item.title}`" loading="lazy" referrerpolicy="no-referrer" />
                            <font-awesome-icon v-else :icon="['fas', 'film']" class="vod-noposter" />
                        </div>
                        <div class="vod-card-body">
                            <div class="vod-title" :title="item.title">{{ item.title }}</div>
                            <div class="vod-meta">
                                <span :class="['pill', item.mediaType === 'series' ? 'TV' : 'MOVIE']">{{ mediaLabel(item.mediaType) }}</span>
                                <span v-if="item.year">{{ item.year }}</span>
                            </div>
                            <div class="vod-sources">
                                <span
                                    v-for="s in item.sources"
                                    :key="s.sourceItemId"
                                    :class="['pill', s.sourceItemId === item.preferredSourceItemId ? 'primary' : 'grey']"
                                    :title="s.sourceItemId === item.preferredSourceItemId ? 'Will be used for download' : 'Also available'"
                                >
                                    {{ s.sourceName }}
                                </span>
                            </div>
                        </div>
                    </RouterLink>
                </div>
                <div v-if="pages > 1" class="vod-pager">
                    <button type="button" class="clickable" :disabled="page <= 1" @click="goPage(page - 1)">Previous</button>
                    <span>Page {{ page }} of {{ pages }}</span>
                    <button type="button" class="clickable" :disabled="page >= pages" @click="goPage(page + 1)">Next</button>
                </div>
            </template>
        </template>
    </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import InfoBar from '@/components/common/InfoBar.vue';
import LoadingIndicator from '@/components/common/LoadingIndicator.vue';
import { ipFetch } from '@/lib/ipFetch';
import { useVodGate } from '@/lib/useVodGate';
import { buildQuery, mediaLabel } from '@/lib/vod';

useVodGate();
const route = useRoute();
const router = useRouter();

const PAGE_SIZE = 48;
const FIELDS = ['q', 'type', 'source', 'sourceType', 'category', 'genre', 'yearFrom', 'yearTo', 'sort'];

const form = ref(Object.fromEntries(FIELDS.map((f) => [f, ''])));
const facets = ref({ sources: [], categories: [], genres: [], years: {} });
const results = ref({ total: 0, items: [] });
const sourceCount = ref(null);
const loading = ref(true);
const error = ref('');
const page = ref(1);
let debounce;
let requestId = 0;

const pages = computed(() => Math.max(1, Math.ceil(results.value.total / PAGE_SIZE)));
const hasFilters = computed(() => FIELDS.some((f) => form.value[f] !== ''));
const noSources = computed(() => sourceCount.value === 0);

const readRoute = () => {
    FIELDS.forEach((f) => {
        form.value[f] = route.query[f] ? String(route.query[f]) : '';
    });
    page.value = parseInt(route.query.page) || 1;
};

const search = async () => {
    const id = ++requestId;
    loading.value = true;
    error.value = '';
    const response = await ipFetch(
        `json-api/vod/search?${buildQuery({ ...form.value, page: page.value, pageSize: PAGE_SIZE })}`
    );
    if (id !== requestId) {
        return;
    }
    if (response.ok) {
        results.value = response.data;
    } else {
        error.value = response.data?.message || 'Search failed';
    }
    loading.value = false;
};

const pushRoute = () => {
    const query = Object.fromEntries(FIELDS.filter((f) => form.value[f] !== '').map((f) => [f, form.value[f]]));
    if (page.value > 1) {
        query.page = String(page.value);
    }
    router.push({ path: '/vod', query });
};

const apply = () => {
    page.value = 1;
    pushRoute();
};

const onSearchInput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(apply, 350);
};

const clearFilters = () => {
    FIELDS.forEach((f) => (form.value[f] = ''));
    apply();
};

const goPage = (n) => {
    page.value = n;
    pushRoute();
    window.scrollTo({ top: 0 });
};

watch(
    () => route.query,
    () => {
        readRoute();
        search();
    }
);

onMounted(async () => {
    readRoute();
    const [facetResponse, sourceResponse] = await Promise.all([ipFetch('json-api/vod/facets'), ipFetch('json-api/vod/sources')]);
    if (facetResponse.ok) {
        facets.value = facetResponse.data;
    }
    if (sourceResponse.ok) {
        sourceCount.value = sourceResponse.data.length;
    }
    await search();
});

onBeforeUnmount(() => clearTimeout(debounce));
</script>

<style lang="less" scoped>
.vod-filters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 1rem;

    input,
    select {
        background-color: @input-background-color;
        color: @input-text-color;
        border: 1px solid @settings-button-border-color;
        border-radius: 4px;
        padding: 6px 8px;
        font-size: 14px;
        max-width: 200px;
    }

    .vod-search {
        flex: 1 1 260px;
        max-width: 360px;
    }

    .vod-year {
        width: 100px;
    }
}

.vod-clear,
.vod-pager button {
    background-color: @settings-button-background-color;
    border: 1px solid @settings-button-border-color;
    color: @primary-text-color;
    border-radius: 4px;
    padding: 6px 14px;
    font-size: 14px;

    &:hover:not(:disabled) {
        background-color: @settings-button-hover-background-color;
        border-color: @settings-button-hover-border-color;
    }

    &:disabled {
        opacity: 0.5;
    }
}

.vod-count {
    color: @subtle-text-color;
    font-size: 13px;
}

.vod-empty {
    text-align: center;
    padding: 3rem 1rem;
    color: @table-text-color;
}

.vod-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 16px;
}

.vod-card {
    display: flex;
    flex-direction: column;
    background-color: @nav-background-color;
    border-radius: 4px;
    overflow: hidden;
    color: @table-text-color;
    transition: background-color 300ms;

    &:hover {
        background-color: @nav-active-background-color;
        text-decoration: none;
    }
}

.vod-poster {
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

    .vod-noposter {
        font-size: 40px;
        color: @grey-pill-background-color;
    }
}

.vod-card-body {
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.vod-title {
    font-weight: 500;
    font-size: 14px;
    color: @primary-text-color;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.vod-meta {
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: 12px;
}

.vod-sources {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.vod-pager {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: center;
    margin-top: 1.5rem;
}
</style>
