import { inject, watch } from 'vue';
import { useRouter } from 'vue-router';

/** VOD pages only exist while the feature is switched on in Settings: otherwise send the visitor home */
export const useVodGate = () => {
    const router = useRouter();
    const globalSettings = inject('globalSettings');
    watch(
        () => globalSettings?.value,
        (settings) => {
            // Settings load asynchronously: an empty object means "not known yet", not "disabled"
            if (settings && Object.keys(settings).length > 0 && settings.VOD_ENABLED !== 'true') {
                router.replace('/');
            }
        },
        { immediate: true, deep: false }
    );
};
