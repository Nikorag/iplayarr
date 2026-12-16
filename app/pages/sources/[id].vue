<template>
    <div class="inner-content">
        <RouterLink to="/settings#media-sources" class="back"><font-awesome-icon :icon="['fas', 'arrow-left']" /> Back to Settings</RouterLink>
        <legend>{{ source?.name || 'Source' }}</legend>
        <InfoBar v-if="error" clazz="danger">{{ error }}</InfoBar>
        <template v-else>
            <div v-if="source" class="summary">
                <span class="pill primary">{{ sourceTypeLabel(source.type) }}</span>
                <span>{{ source.itemCount }} items</span>
                <span v-if="source.lastSyncAt">Last synced {{ formatDate(source.lastSyncAt) }}</span>
                <span v-if="!source.enabled" class="pill grey">Disabled</span>
            </div>
            <InfoBar v-if="source?.lastError" clazz="warning">{{ source.lastError }}</InfoBar>

            <legend class="sub">Content</legend>
            <div class="filters">
                <input v-model="q" type="search" placeholder="Search this source" aria-label="Search this source" @input="onInput" />
                <select v-model="category" aria-label="Category" @change="reload">
                    <option value="">All categories</option>
                    <option v-for="c in content.categories" :key="`${c.mediaType}-${c.id}`" :value="c.id">{{ c.name }} ({{ c.itemCount }})</option>
                </select>
                <select v-model="type" aria-label="Media type" @change="reload">
                    <option value="">All types</option>
                    <option value="movie">Films</option>
                    <option value="series">Series</option>
                </select>
            </div>
            <LoadingIndicator v-if="loading" />
            <p v-else-if="!content.items.length">Nothing found.</p>
            <table v-else class="contentTable">
                <thead>
                    <tr><th>Title</th><th>Type</th><th>Category</th><th>Status</th></tr>
                </thead>
                <tbody>
                    <tr v-for="i in content.items" :key="i.id">
                        <td><RouterLink :to="`/vod/${i.itemId}`">{{ i.title }}</RouterLink></td>
                        <td><span :class="['pill', i.mediaType === 'series' ? 'TV' : 'MOVIE']">{{ mediaLabel(i.mediaType) }}</span></td>
                        <td>{{ i.categoryName || '-' }}</td>
                        <td>
                            <span :class="['pill', i.available ? 'success' : 'grey']">{{ i.available ? 'Available' : 'No longer offered' }}</span>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div v-if="pages > 1" class="pager">
                <button type="button" class="clickable" :disabled="page <= 1" @click="goPage(page - 1)">Previous</button>
                <span>Page {{ page }} of {{ pages }}</span>
                <button type="button" class="clickable" :disabled="page >= pages" @click="goPage(page + 1)">Next</button>
            </div>

            <legend class="sub">Recent synchronisations</legend>
            <p v-if="!runs.length">No synchronisations yet.</p>
            <table v-else class="contentTable">
                <thead>
                    <tr><th>Started</th><th>Result</th><th>Seen</th><th>Added</th><th>Updated</th><th>Removed</th><th>Details</th></tr>
                </thead>
                <tbody>
                    <tr v-for="r in runs" :key="r.id || r.startedAt">
                        <td>{{ formatDate(r.startedAt) }}</td>
                        <td><span :class="['pill', r.result === 'success' ? 'success' : r.result === 'partial' ? 'warn' : r.result === 'running' ? 'grey' : 'error']">{{ r.result }}</span></td>
                        <td>{{ r.seen }}</td>
                        <td>{{ r.added }}</td>
                        <td>{{ r.updated }}</td>
                        <td>{{ r.removed }}</td>
                        <td class="details">
                            <div v-if="r.error" class="err">{{ r.error }}</div>
                            <div v-for="w in r.warnings" :key="w">{{ w }}</div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </template>
    </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';

import InfoBar from '@/components/common/InfoBar.vue';
import LoadingIndicator from '@/components/common/LoadingIndicator.vue';
import { ipFetch } from '@/lib/ipFetch';
import { useVodGate } from '@/lib/useVodGate';
import { formatDate } from '@/lib/utils';
import { buildQuery, mediaLabel, sourceTypeLabel } from '@/lib/vod';

useVodGate();
const route = useRoute();
const id = route.params.id;
const PAGE_SIZE = 50;

const source = ref(null);
const content = ref({ total: 0, items: [], categories: [] });
const runs = ref([]);
const error = ref('');
const loading = ref(true);
const q = ref('');
const category = ref('');
const type = ref('');
const page = ref(1);
let debounce;

const pages = computed(() => Math.max(1, Math.ceil(content.value.total / PAGE_SIZE)));

const loadContent = async () => {
    loading.value = true;
    const response = await ipFetch(
        `json-api/vod/sources/${id}/content?${buildQuery({ q: q.value, category: category.value, type: type.value, page: page.value, pageSize: PAGE_SIZE })}`
    );
    if (response.ok) {
        content.value = response.data;
    } else {
        error.value = response.data?.message || 'Unable to load this source';
    }
    loading.value = false;
};

const reload = () => {
    page.value = 1;
    loadContent();
};
const onInput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(reload, 350);
};
const goPage = (n) => {
    page.value = n;
    loadContent();
};

onMounted(async () => {
    const [sources, runResponse] = await Promise.all([ipFetch('json-api/vod/sources'), ipFetch(`json-api/vod/sources/${id}/runs`)]);
    source.value = sources.ok ? sources.data.find((s) => s.id === id) : null;
    if (sources.ok && !source.value) {
        error.value = 'Source not found';
        loading.value = false;
        return;
    }
    runs.value = runResponse.ok ? runResponse.data : [];
    await loadContent();
});

onBeforeUnmount(() => clearTimeout(debounce));
</script>

<style lang="less" scoped>
.back {
    display: inline-block;
    margin-bottom: 1rem;
    color: @subtle-text-color;
}

.summary {
    display: flex;
    gap: 12px;
    align-items: center;
    margin-bottom: 1rem;
    color: @table-text-color;
}

.filters {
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
    }
}

.contentTable {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
    color: @table-text-color;
    margin-bottom: 1rem;

    th {
        text-align: left;
        padding: 8px;
        border-bottom: 1px solid @table-border-color;
    }

    td {
        padding: 8px;
        border-top: 1px solid @table-border-color;
        vertical-align: top;
    }

    .err {
        color: @error-color;
    }

    .details {
        font-size: 12px;
    }
}

.pager {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: center;
    margin-bottom: 2rem;

    button {
        background-color: @settings-button-background-color;
        border: 1px solid @settings-button-border-color;
        color: @primary-text-color;
        border-radius: 4px;
        padding: 6px 14px;

        &:disabled {
            opacity: 0.5;
        }
    }
}
</style>
