import { defineEventHandler, getRouterParam, setResponseStatus } from 'h3';

import catalogueService from '../../../../service/vod/catalogueService';
import { ApiError } from '../../../../types/responses/ApiResponse';

export default defineEventHandler(async (event) => {
    const id = getRouterParam(event, 'id') as string;
    let item = await catalogueService.getItem(id);
    if (!item) {
        setResponseStatus(event, 404);
        return { error: ApiError.API_NOT_FOUND, message: 'Not found' };
    }
    // Fill in provider details (plot, genres, duration) the first time an item is opened; never let it block the page
    const preferred = item.preferredSourceItemId;
    if (preferred && item.mediaType === 'movie') {
        await Promise.race([catalogueService.ensureDetails(preferred).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 6000))]);
        item = (await catalogueService.getItem(id)) ?? item;
    }
    return item;
});
