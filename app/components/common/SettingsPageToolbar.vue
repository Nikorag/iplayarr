<template>
    <div class="SettingsPageToolbar">
        <div>
            <button
                v-if="icons.some((i) => i == 'delete')"
                class="SettingsPageToolbar-button clickable"
                @click="emit('deleteQueueItem')"
            >
                <font-awesome-icon :icon="['fas', 'trash']" />
                <div class="SettingsPageToolbar-label">
                    {{ deleteLabel }}
                </div>
            </button>
            <button
                v-if="icons.some((i) => i == 'pause')"
                class="SettingsPageToolbar-button clickable"
                :class="{ enabled: paused }"
                :aria-pressed="paused"
                @click="emit('togglePause')"
            >
                <font-awesome-icon :icon="['fas', paused ? 'play' : 'pause']" />
                <div class="SettingsPageToolbar-label">{{ paused ? 'Resume Queue' : 'Pause Queue' }}</div>
            </button>
            <button
                v-if="icons.some((i) => i == 'save')"
                class="SettingsPageToolbar-button clickable"
                :class="{ unsaved: saveEnabled && !saving }"
                :disabled="!saveEnabled || saving"
                @click="emit('save')"
            >
                <font-awesome-icon :icon="['fas', saving ? 'spinner' : 'floppy-disk']" :class="{ spin: saving }" />
                <div class="SettingsPageToolbar-label">{{ saving ? 'Saving…' : saveEnabled ? 'Save Changes' : 'No Changes' }}</div>
            </button>
            <button
                v-if="icons.some((i) => i == 'advanced')"
                :class="['SettingsPageToolbar-button clickable', advancedEnabled ? 'enabled' : '']"
                :aria-pressed="advancedEnabled"
                @click="emit('toggleAdvanced')"
            >
                <font-awesome-icon :icon="['fas', 'cog']" />
                <div class="SettingsPageToolbar-label">Toggle Advanced</div>
            </button>
            <button
                v-if="icons.some((i) => i == 'download')"
                class="SettingsPageToolbar-button clickable"
                @click="emit('download')"
            >
                <font-awesome-icon :icon="['fas', 'download']" />
                <div class="SettingsPageToolbar-label">Download</div>
            </button>
            <button
                v-if="icons.some((i) => i == 'follow')"
                class="SettingsPageToolbar-button clickable"
                @click="emit('toggleFollow')"
            >
                <font-awesome-icon :icon="['fas', followStatus ? 'person-walking' : 'person']" />
                <div class="SettingsPageToolbar-label">
                    {{ followStatus ? 'Following' : 'Not Following' }}
                </div>
            </button>
            <button
                v-if="icons.some((i) => i == 'refresh')"
                class="SettingsPageToolbar-button clickable"
                @click="emit('refresh')"
            >
                <font-awesome-icon :icon="['fas', 'rotate']" />
                <div class="SettingsPageToolbar-label">Re-run Checks</div>
            </button>
            <button
                v-if="icons.some((i) => i == 'arrImport')"
                class="SettingsPageToolbar-button clickable"
                @click="emit('arrImport')"
            >
                <font-awesome-icon :icon="['fas', 'hat-wizard']" />
                <div class="SettingsPageToolbar-label">Arr Import</div>
            </button>
        </div>
        <div>
            <template v-if="icons.some((i) => i == 'filter')">
                <button
                    :class="['SettingsPageToolbar-button clickable', filterEnabled ? 'enabled' : '']"
                    @click="toggleFilter"
                >
                    <font-awesome-icon :icon="['fas', 'filter']" />
                    <div class="SettingsPageToolbar-label">Filter</div>
                </button>
                <div v-if="showFilterDropdown" ref="dropdownDiv" class="filterDropdown">
                    <ul>
                        <li
                            v-for="option in filterOptions"
                            :key="option"
                            :class="['clickable', selectedFilter == option ? 'selected' : '']"
                            @click="selectFilter(option)"
                        >
                            <div>
                                {{ option }}
                            </div>
                            <div>
                                <font-awesome-icon v-if="selectedFilter == option" :icon="['fas', 'check']" />
                            </div>
                        </li>
                    </ul>
                </div>
            </template>
        </div>
    </div>
</template>

<script setup>
import { defineEmits, defineProps, onBeforeUnmount, ref } from 'vue';

const emit = defineEmits([
    'save',
    'toggleAdvanced',
    'download',
    'toggleFollow',
    'selectFilter',
    'deleteQueueItem',
    'togglePause',
    'arrImport',
    'refresh',
]);
const showFilterDropdown = ref(false);
const dropdownDiv = ref(null);

defineProps({
    saveEnabled: {
        type: Boolean,
        required: false,
        default: true,
    },
    icons: {
        type: Array,
        required: false,
        default: () => [],
    },
    paused: {
        type: Boolean,
        required: false,
        default: false,
    },
    saving: {
        type: Boolean,
        required: false,
        default: false,
    },
    advancedEnabled: {
        type: Boolean,
        required: false,
        default: false,
    },
    followStatus: {
        type: Boolean,
        required: false,
        default: true,
    },
    filterOptions: {
        type: Array,
        required: false,
        default: () => [],
    },
    selectedFilter: {
        type: String,
        required: false,
    },
    filterEnabled: {
        type: Boolean,
        required: false,
        default: false,
    },
    deleteLabel: {
        type: String,
        required: false,
        default: 'Stop',
    },
});

const selectFilter = (option) => {
    showFilterDropdown.value = false;
    document.removeEventListener('click', handleClickOutside);
    emit('selectFilter', option);
};

const toggleFilter = () => {
    showFilterDropdown.value = !showFilterDropdown.value;

    if (showFilterDropdown.value) {
        setTimeout(() => {
            document.addEventListener('click', handleClickOutside);
        }, 0); // Delay adding listener to avoid catching the current click event
    } else {
        document.removeEventListener('click', handleClickOutside);
    }
};

onBeforeUnmount(() => {
    document.removeEventListener('click', handleClickOutside);
});

const handleClickOutside = (event) => {
    if (showFilterDropdown.value && dropdownDiv.value && !dropdownDiv.value.contains(event.target)) {
        showFilterDropdown.value = false;
        document.removeEventListener('click', handleClickOutside);
    }
};
</script>

<style lang="less">
.SettingsPageToolbar {
    height: 60px;
    background-color: @toolbar-background-color;
    display: flex;
    padding: 0px 1rem;
    // Keep Save in reach while scrolling a long form
    position: sticky;
    top: 0;
    z-index: 2;

    > div {
        flex: 1;
        display: flex;

        &:nth-of-type(2) {
            justify-content: flex-end;
        }

        button {
            padding-top: 4px;
            min-width: 60px;
            width: min-content;
            text-align: center;
            background-color: transparent;
            border: 0px;
            height: 100%;

            &:hover {
                svg {
                    color: @brand-color;
                }
            }

            svg {
                color: @toolbar-text-color;
                height: 21px;
            }

            &.enabled {
                svg {
                    color: @brand-color;
                }
            }

            &:disabled {
                cursor: default;
                opacity: 0.6;

                &:hover svg {
                    color: @toolbar-text-color;
                }
            }

            // Something to save: colour the icon and label so it reads as the primary action
            &.unsaved {
                svg {
                    color: @brand-color;
                }

                .SettingsPageToolbar-label {
                    color: @brand-color;
                    font-weight: bold;
                }
            }

            &:focus-visible {
                outline: 2px solid @primary-color;
                outline-offset: -2px;
            }
        }

        .SettingsPageToolbar-label {
            color: @primary-text-color;
            font-size: 11px;
        }

        .filterDropdown {
            position: absolute;
            top: 120px;
            background-color: @nav-background-color;
            width: 180px;

            ul {
                list-style: none;
                padding: 0px;
                width: 100%;
                display: block;
                margin: 0px;

                li {
                    display: flex;
                    // margin: 1.2rem 0px;
                    padding: 0.8rem 1rem;
                    border-bottom: 1px solid @login-panel-header-color;

                    > div {
                        flex: 3;

                        &:nth-of-type(2) {
                            flex: 1;
                            text-align: right;
                        }
                    }

                    &.selected,
                    &:hover {
                        color: @brand-color;
                        background-color: @nav-active-background-color;
                    }
                }
            }
        }
    }
}
</style>
