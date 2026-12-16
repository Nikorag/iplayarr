import { defineEventHandler, getQuery, setResponseStatus } from 'h3';

import iplayerDetailsService from '../../service/iplayerDetailsService';
import queueService from '../../service/queueService';
import vodArrService, { isVodPid } from '../../service/vod/vodArrService';
import vodDownloadService from '../../service/vod/vodDownloadService';
import { VideoType } from '../../types/IPlayerSearchResult';
import { ApiError, ApiResponse } from '../../types/responses/ApiResponse';
import { IPlayerMetadataResponse } from '../../types/responses/IPlayerMetadataResponse';
import { isValidPid } from '../../utils/security';
import { vodError } from '../../utils/vodRoute';

export default defineEventHandler(async (event) => {
    const { pid } = getQuery(event) as any;
    let { nzbName, type } = getQuery(event) as any;

    if (!isValidPid(pid)) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT, message: 'Invalid programme id' } as ApiResponse;
    }

    // A VOD result: queued from its source, in the mode chosen in Settings
    if (isVodPid(pid)) {
        try {
            const ids = await vodArrService.resolvePid(pid);
            if (!ids) {
                setResponseStatus(event, 404);
                return { error: ApiError.API_NOT_FOUND, message: 'That item is no longer available' } as ApiResponse;
            }
            await vodDownloadService.enqueue(ids.sourceItemId, ids.episodeId);
            return { status: true };
        } catch (error) {
            return vodError(event, error);
        }
    }

    if (!nzbName || !type) {
        try {
            const metadata: IPlayerMetadataResponse | undefined = await iplayerDetailsService.getMetadata(pid);
            if (!metadata?.programme.display_title) {
                setResponseStatus(event, 500);
                return { error: ApiError.INTERNAL_ERROR, message: 'Unable to find episode details' } as ApiResponse;
            }
            if (!type) {
                const formatCategory = metadata.programme.categories?.find(({ type }) => type == 'format');
                type = formatCategory?.key == 'films' ? VideoType.MOVIE : VideoType.TV;
            }
            if (!nzbName) {
                const { title, subtitle } = metadata.programme.display_title!;
                nzbName = `${title}${type == VideoType.TV && subtitle ? `.${subtitle}` : ''}`;
                nzbName = nzbName.replaceAll('.', '_');
                nzbName = nzbName.replaceAll(' ', '.');
            }
        } catch {
            setResponseStatus(event, 500);
            return { error: ApiError.INTERNAL_ERROR, message: 'Unable to find episode details' } as ApiResponse;
        }
    }

    queueService.addToQueue(pid, nzbName, type);
    return { status: true };
});
