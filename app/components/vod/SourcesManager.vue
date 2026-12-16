<template>
    <section id="media-sources" class="sources-manager">
        <legend>Media Sources</legend>
        <p class="intro">
            Add M3U playlists and Xtream Codes accounts to discover and download their VOD content. Changes here are saved
            straight away, separately from the settings above.
        </p>
        <div class="toolbar">
            <button type="button" class="clickable" @click="openForm()">
                <font-awesome-icon :icon="['fas', 'plus']" /> Add source
            </button>
            <button v-if="sources.length" type="button" class="clickable" @click="syncAll">
                <font-awesome-icon :icon="['fas', 'rotate']" /> Sync all
            </button>
        </div>
        <InfoBar v-if="loadError" clazz="danger">{{ loadError }}</InfoBar>
        <p v-else-if="loaded && !sources.length">No sources yet.</p>
        <div v-if="sources.length" class="scroll-x">
            <table class="sourcesTable">
                <thead>
                    <tr>
                        <th>Name</th>
                        <th>Type</th>
                        <th>Enabled</th>
                        <th>Connection</th>
                        <th>Last attempt</th>
                        <th>Last success</th>
                        <th>Result</th>
                        <th>Items</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="s in sources" :key="s.id" :class="{ off: !s.enabled }">
                        <td>
                            <div class="name">{{ s.name }}</div>
                            <div class="url" :title="s.displayUrl">{{ s.displayUrl }}</div>
                            <div v-if="s.lastError" class="err" :title="s.lastError">{{ truncate(s.lastError) }}</div>
                        </td>
                        <td><span class="pill primary">{{ sourceTypeLabel(s.type) }}</span></td>
                        <td>
                            <CheckInput :model-value="s.enabled" :aria-label="`Enable ${s.name}`" @update:model-value="(v) => toggle(s, v)" />
                        </td>
                        <td>
                            <span :class="['pill', s.connectionStatus === 'ok' ? 'success' : s.connectionStatus === 'error' ? 'error' : 'grey']">
                                {{ s.connectionStatus === 'ok' ? 'Connected' : s.connectionStatus === 'error' ? 'Error' : 'Untested' }}
                            </span>
                        </td>
                        <td>{{ formatDate(s.lastAttemptAt) || '-' }}</td>
                        <td>{{ formatDate(s.lastSyncAt) || '-' }}</td>
                        <td>
                            <span v-if="s.syncing || s.lastSyncResult === 'running'" class="pill warn">
                                <font-awesome-icon class="spin" :icon="['fas', 'spinner']" /> Syncing
                            </span>
                            <span v-else-if="s.lastSyncResult" :class="['pill', resultClass(s.lastSyncResult)]">{{ s.lastSyncResult }}</span>
                            <span v-else class="pill grey">never</span>
                        </td>
                        <td>{{ s.itemCount }}</td>
                        <td class="actions">
                            <button type="button" class="clickable" :title="`Test ${s.name}`" :aria-label="`Test ${s.name}`" @click="testSource(s)">
                                <font-awesome-icon :icon="['fas', testingId === s.id ? 'spinner' : 'plug']" :class="{ spin: testingId === s.id }" />
                            </button>
                            <button type="button" class="clickable" :disabled="!s.enabled || s.syncing" :title="`Sync ${s.name} now`" :aria-label="`Sync ${s.name} now`" @click="syncSource(s)">
                                <font-awesome-icon :icon="['fas', 'rotate']" />
                            </button>
                            <RouterLink :to="`/sources/${s.id}`" class="icon-link" :title="`View content of ${s.name}`" :aria-label="`View content of ${s.name}`">
                                <font-awesome-icon :icon="['fas', 'list']" />
                            </RouterLink>
                            <button type="button" class="clickable" :title="`Edit ${s.name}`" :aria-label="`Edit ${s.name}`" @click="openForm(s)">
                                <font-awesome-icon :icon="['fas', 'pen']" />
                            </button>
                            <button type="button" class="clickable" :title="`Delete ${s.name}`" :aria-label="`Delete ${s.name}`" @click="remove(s)">
                                <font-awesome-icon :icon="['fas', 'trash']" />
                            </button>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </section>
</template>

<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useModal } from 'vue-final-modal';

import CheckInput from '@/components/common/form/CheckInput.vue';
import InfoBar from '@/components/common/InfoBar.vue';
import SourceForm from '@/components/modals/SourceForm.vue';
import dialogService from '@/lib/dialogService';
import { ipFetch } from '@/lib/ipFetch';
import toastService from '@/lib/toastService';
import { formatDate } from '@/lib/utils';
import { sourceTypeLabel } from '@/lib/vod';

const socket = inject('socket');
const sources = ref([]);
const loaded = ref(false);
const loadError = ref('');
const testingId = ref('');
let poll;

const anySyncing = computed(() => sources.value.some((s) => s.syncing || s.lastSyncResult === 'running'));

const truncate = (text) => (text.length > 90 ? `${text.slice(0, 90)}…` : text);
const resultClass = (r) => (r === 'success' ? 'success' : r === 'partial' ? 'warn' : 'error');

const load = async () => {
    const response = await ipFetch('json-api/vod/sources');
    if (response.ok) {
        sources.value = response.data;
        loadError.value = '';
    } else {
        loadError.value = response.data?.message || 'Unable to load sources';
    }
    loaded.value = true;
};

const openForm = (source) => {
    const modal = useModal({
        component: SourceForm,
        attrs: {
            source,
            onSaved: async () => {
                modal.close();
                toastService.success(source ? 'Source updated' : 'Source added');
                await load();
            },
        },
    });
    modal.open();
};

const toggle = async (source, enabled) => {
    const response = await ipFetch(`json-api/vod/sources/${source.id}`, 'PUT', { enabled });
    if (!response.ok) {
        toastService.error(response.data?.message || 'Could not update the source');
    }
    await load();
};

const testSource = async (source) => {
    testingId.value = source.id;
    const response = await ipFetch(`json-api/vod/sources/${source.id}/test`, 'POST');
    testingId.value = '';
    if (response.ok && response.data.ok) {
        toastService.success(`${source.name}: ${response.data.message}`);
    } else {
        toastService.error(`${source.name}: ${response.data?.message || 'Test failed'}`);
    }
    await load();
};

const syncSource = async (source) => {
    const response = await ipFetch(`json-api/vod/sources/${source.id}/sync`, 'POST');
    if (!response.ok) {
        toastService.error(response.data?.message || 'Could not start the sync');
    }
    await load();
};

const syncAll = async () => {
    await ipFetch('json-api/vod/sync', 'POST');
    toastService.success('Synchronisation started');
    await load();
};

const remove = async (source) => {
    if (
        await dialogService.confirm(
            'Delete source',
            `Delete "${source.name}"?`,
            'Its discovered catalogue entries are removed too, except titles that other sources also provide.',
            { confirmLabel: 'Delete', confirmVariant: 'danger' }
        )
    ) {
        const response = await ipFetch(`json-api/vod/sources/${source.id}`, 'DELETE');
        if (!response.ok) {
            toastService.error(response.data?.message || 'Could not delete the source');
        }
        await load();
    }
};

const startPolling = () => {
    clearInterval(poll);
    poll = setInterval(() => {
        if (anySyncing.value) {
            load();
        }
    }, 4000);
};

const listen = () => socket?.value?.on('vod_sync', () => load());
watch(socket, listen);

onMounted(async () => {
    await load();
    listen();
    startPolling();
});

onBeforeUnmount(() => {
    clearInterval(poll);
    socket?.value?.off('vod_sync');
});
</script>

<style lang="less" scoped>
.sources-manager {
    margin-top: 2.5rem;
}

.intro {
    color: @table-text-color;
}

.toolbar {
    display: flex;
    gap: 8px;
    margin: 1rem 0;

    button {
        background-color: @settings-button-background-color;
        border: 1px solid @settings-button-border-color;
        color: @primary-text-color;
        border-radius: 4px;
        padding: 6px 14px;
        font-size: 14px;

        &:hover {
            background-color: @settings-button-hover-background-color;
            border-color: @settings-button-hover-border-color;
        }
    }
}

.sourcesTable {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
    color: @table-text-color;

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

    tr.off {
        opacity: 0.6;
    }

    .name {
        font-weight: 500;
        color: @primary-text-color;
    }

    .url,
    .err {
        font-size: 12px;
        max-width: 280px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: @subtle-text-color;
    }

    .err {
        color: @error-color;
        white-space: normal;
    }

    .actions {
        white-space: nowrap;

        button,
        .icon-link {
            background: transparent;
            border: 0;
            color: @primary-text-color;
            padding: 4px 6px;

            &:hover:not(:disabled) {
                color: @brand-color;
            }

            &:disabled {
                opacity: 0.4;
            }
        }
    }
}
</style>
