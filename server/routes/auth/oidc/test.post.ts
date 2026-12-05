import { defineEventHandler, readBody, sendRedirect, setResponseStatus } from 'h3';

import OIDCService from '../../../service/auth/OIDCService';
import sessionService from '../../../service/auth/sessionService';
import { ApiError, ApiResponse } from '../../../types/responses/ApiResponse';

// Tries out OIDC settings before they are saved. It makes iPlayarr fetch whatever discovery URL it is given,
// so, like the settings page it belongs to, it is only for a logged in user.
export default defineEventHandler(async (event) => {
    if (!(await sessionService.getUser(event))) {
        setResponseStatus(event, 401);
        return { error: ApiError.NOT_AUTHORISED } as ApiResponse;
    }

    const { OIDC_CONFIG_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_CALLBACK_HOST } =
        (await readBody(event).catch(() => undefined)) ?? {};

    let configUrl: URL | undefined;
    try {
        configUrl = new URL(OIDC_CONFIG_URL);
    } catch {
        configUrl = undefined;
    }
    if (!configUrl || !['http:', 'https:'].includes(configUrl.protocol) || !OIDC_CLIENT_ID || !OIDC_CALLBACK_HOST) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT } as ApiResponse;
    }

    try {
        const authUrl = await OIDCService.oidcConnection(
            event,
            configUrl.toString(),
            OIDC_CLIENT_ID,
            OIDC_CLIENT_SECRET,
            OIDC_CALLBACK_HOST,
            'test'
        );
        return sendRedirect(event, authUrl);
    } catch (error: any) {
        setResponseStatus(event, 502);
        return {
            error: ApiError.INTERNAL_ERROR,
            message: `Could not reach the OIDC provider: ${error?.message ?? error}`,
        } as ApiResponse;
    }
});
