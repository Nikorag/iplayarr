<template>
    <IPlayarrModal
        :title="isEdit ? 'Edit Source' : 'Add Source'"
        :show-close="true"
        close-label="Cancel"
        :show-confirm="true"
        confirm-label="Save"
        :confirm-loading="saving"
        :click-to-close="false"
        @confirm="save"
    >
        <InfoBar v-if="formError" clazz="danger" role="alert">{{ formError }}</InfoBar>
        <SelectInput
            v-model="form.type"
            name="Type"
            tooltip="The kind of source."
            :options="typeOptions"
            :disabled="isEdit"
            :error="errors.type"
        />
        <TextInput v-model="form.name" name="Name" tooltip="A name to recognise this source by." required :error="errors.name" />
        <TextInput
            v-model="form.url"
            :name="isXtream ? 'Server URL' : 'Playlist URL'"
            :tooltip="isXtream ? 'For example http://provider.example:8080' : 'The M3U playlist address. It may contain a token or credentials.'"
            :placeholder="isEdit ? `${source.displayUrl} (leave blank to keep)` : ''"
            :required="!isEdit"
            :error="errors.url"
        />
        <TextInput
            v-model="form.username"
            name="Username"
            :tooltip="isXtream ? undefined : 'Optional. Sent as basic authentication to the playlist server.'"
            :required="isXtream"
            :error="errors.username"
        />
        <TextInput
            v-model="form.password"
            name="Password"
            type-override="password"
            :tooltip="source?.hasPassword ? 'A password is saved. Leave blank to keep it.' : isXtream ? undefined : 'Optional.'"
            :placeholder="source?.hasPassword ? '••••••••' : ''"
            :required="isXtream && !source?.hasPassword"
            :error="errors.password"
        />
        <SelectInput v-model="enabledValue" name="Enabled" tooltip="A disabled source is not searched or synchronised, but nothing is deleted." :options="enabledOptions" />

        <TextInput
            v-model="form.config.proxy"
            name="Proxy"
            tooltip="Optional http(s) proxy for everything fetched from this source, such as a VPN exit in the provider's country, e.g. http://gluetun:8888. Leave blank to connect directly. Addresses with a username or password are not supported."
            placeholder="http://host:port"
            :error="errors.proxy"
        />

        <legend class="sub">Synchronisation</legend>
        <SelectInput v-model="autoValue" name="Automatic sync" tooltip="Include this source in scheduled synchronisations." :options="enabledOptions" />
        <TextInput
            v-model="form.config.syncIntervalHours"
            name="Minimum hours between syncs"
            tooltip="0 syncs on every scheduled run."
            type-override="number"
            :error="errors.syncIntervalHours"
        />
        <SelectInput
            v-if="isXtream"
            v-model="seriesValue"
            name="Include series"
            tooltip="Also catalogue series. Episodes are fetched when you open a series."
            :options="enabledOptions"
        />
        <SelectInput
            v-else
            v-model="ambiguousValue"
            name="Include unclear entries"
            tooltip="Keep entries that look neither clearly live TV nor clearly VOD."
            :options="enabledOptions"
        />

        <div class="button-container">
            <span v-if="testResult" :class="['test-result', testResult.ok ? 'ok' : 'bad']" role="status">
                {{ testResult.message }}
            </span>
            <button type="button" class="test-button clickable" :disabled="testing" @click="test">
                <font-awesome-icon v-if="testing" class="spin" :icon="['fas', 'spinner']" />
                <span v-else>Test connection</span>
            </button>
        </div>
    </IPlayarrModal>
</template>

<script setup>
import { computed, defineEmits, defineProps, ref } from 'vue';

import { ipFetch } from '@/lib/ipFetch';

import SelectInput from '../common/form/SelectInput.vue';
import TextInput from '../common/form/TextInput.vue';
import InfoBar from '../common/InfoBar.vue';
import IPlayarrModal from './IPlayarrModal.vue';

const props = defineProps({
    source: { type: Object, default: undefined },
});
const emit = defineEmits(['saved']);

const isEdit = computed(() => !!props.source);
const typeOptions = [
    { key: 'm3u', value: 'M3U playlist' },
    { key: 'xtream', value: 'Xtream Codes account' },
];
const enabledOptions = [
    { key: 'true', value: 'Yes' },
    { key: 'false', value: 'No' },
];

const form = ref({
    type: props.source?.type ?? 'm3u',
    name: props.source?.name ?? '',
    url: '',
    username: props.source?.username ?? '',
    password: '',
    enabled: props.source?.enabled ?? true,
    config: {
        autoSync: props.source?.config.autoSync ?? true,
        syncIntervalHours: props.source?.config.syncIntervalHours ?? 0,
        proxy: props.source?.config.proxy ?? '',
        includeSeries: props.source?.config.includeSeries ?? true,
        includeAmbiguous: props.source?.config.includeAmbiguous ?? false,
    },
});
const errors = ref({});
const formError = ref('');
const saving = ref(false);
const testing = ref(false);
const testResult = ref(null);

const isXtream = computed(() => form.value.type === 'xtream');

const boolProxy = (get, set) => computed({ get: () => String(get()), set: (v) => set(v === 'true') });
const enabledValue = boolProxy(() => form.value.enabled, (v) => (form.value.enabled = v));
const autoValue = boolProxy(() => form.value.config.autoSync, (v) => (form.value.config.autoSync = v));
const seriesValue = boolProxy(() => form.value.config.includeSeries, (v) => (form.value.config.includeSeries = v));
const ambiguousValue = boolProxy(() => form.value.config.includeAmbiguous, (v) => (form.value.config.includeAmbiguous = v));

const payload = () => {
    const body = {
        type: form.value.type,
        name: form.value.name,
        username: form.value.username,
        enabled: form.value.enabled,
        config: { ...form.value.config, syncIntervalHours: Number(form.value.config.syncIntervalHours) || 0 },
    };
    // Blank means "keep what is stored"
    if (form.value.url) {
        body.url = form.value.url;
    }
    if (form.value.password) {
        body.password = form.value.password;
    }
    return body;
};

const save = async () => {
    saving.value = true;
    errors.value = {};
    formError.value = '';
    const response = isEdit.value
        ? await ipFetch(`json-api/vod/sources/${props.source.id}`, 'PUT', payload())
        : await ipFetch('json-api/vod/sources', 'POST', payload());
    saving.value = false;
    if (response.ok) {
        emit('saved', response.data);
    } else {
        errors.value = response.data?.invalid_fields ?? {};
        if (!Object.keys(errors.value).length) {
            formError.value = response.data?.message || 'The source could not be saved';
        }
    }
};

const test = async () => {
    testing.value = true;
    testResult.value = null;
    errors.value = {};
    const query = isEdit.value ? `?id=${props.source.id}` : '';
    const response = await ipFetch(`json-api/vod/sources/test${query}`, 'POST', payload());
    testing.value = false;
    if (response.ok) {
        testResult.value = response.data;
    } else {
        errors.value = response.data?.invalid_fields ?? {};
        testResult.value = { ok: false, message: response.data?.message || 'Could not test the source' };
    }
};
</script>

<style lang="less" scoped>
.button-container {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: flex-end;
}

.test-result {
    font-size: 13px;

    &.ok {
        color: @success-color;
    }

    &.bad {
        color: @error-color;
    }
}
</style>
