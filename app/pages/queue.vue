<template>
    <SettingsPageToolbar
        :icons="['pause', 'delete', 'filter']"
        :paused="queuePaused"
        delete-label="Remove"
        :filter-options="filterOptions"
        :selected-filter="filter"
        :filter-enabled="filter !== 'All'"
        @toggle-pause="togglePause"
        @delete-queue-item="deleteItems"
        @select-filter="selectFilter"
    />
    <div class="inner-content scroll-x">
        <QueueTable ref="queueTable" :queue="queue" :history="history" :filter="filter" />
    </div>
</template>

<script setup>
import { inject, onMounted, provide, ref } from 'vue';

import SettingsPageToolbar from '@/components/common/SettingsPageToolbar.vue';
import dialogService from '@/lib/dialogService';
import { ipFetch } from '@/lib/ipFetch';

import QueueTable from '../components/queue/QueueTable.vue';

const queue = inject('queue');
const history = inject('history');

const queueTable = ref(null);

const apps = ref([]);
provide('apps', apps);

const queuePaused = ref(false);
const togglePause = async () => {
    const { paused } = (await ipFetch(`json-api/queue/${queuePaused.value ? 'resume' : 'pause'}`, 'PUT')).data;
    queuePaused.value = paused;
};

const filterOptions = ref(['All', 'In Progress', 'Queued', 'Complete']);
const filter = ref('All');

const selectFilter = (option) => {
    filter.value = option;
};

onMounted(async () => {
    apps.value = (await ipFetch('json-api/apps')).data;
    queuePaused.value = (await ipFetch('json-api/queue/state')).data.paused;
});

const deleteItems = async () => {
    const queueItems = queueTable.value.selectedQueue;
    const historyItems = queueTable.value.selectedHistory;
    if (queueItems.length == 0 && historyItems.length == 0) {
        return;
    }
    const count = queueItems.length + historyItems.length;
    if (await dialogService.confirm('Remove From Queue', `Are you sure you want to remove these ${count} items?`)) {
        for (const { pid } of queueItems) {
            await ipFetch(`json-api/queue/queue?pid=${pid}`, 'DELETE');
        }

        for (const { pid } of historyItems) {
            await ipFetch(`json-api/queue/history?pid=${pid}`, 'DELETE');
        }
    }
};
</script>
