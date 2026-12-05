import { defineEventHandler, getQuery, setResponseStatus } from 'h3';

import iplayerDetailsService from '../../service/iplayerDetailsService';
import { ApiError, ApiResponse } from '../../types/responses/ApiResponse';
import { isValidPid } from '../../utils/security';

export default defineEventHandler(async (event) => {
    const { pid } = getQuery(event) as any;
    // The pid goes into the URL of a request to the BBC
    if (!isValidPid(pid)) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT, message: 'Invalid programme id' } as ApiResponse;
    }
    const details = await iplayerDetailsService.details([pid]);
    return details[0];
});
