import { defineEventHandler, getQuery, sendRedirect, setHeader, setResponseStatus } from 'h3';

import OIDCService from '../../../service/auth/OIDCService';
import sessionService from '../../../service/auth/sessionService';
import configService from '../../../service/configService';
import { IplayarrParameter } from '../../../types/IplayarrParameters';
import { ApiError, ApiResponse } from '../../../types/responses/ApiResponse';
import { withBasePath } from '../../../utils/basePath';
import { safeEqual } from '../../../utils/security';

export default defineEventHandler(async (event) => {
    const query = getQuery(event);
    const session = await sessionService.get(event);
    const { codeVerifier, state, oidcTest } = session.data;

    // The flow must have been started by this browser session: same state, and a verifier to finish it with
    if (typeof query.code !== 'string' || !codeVerifier || !state || !safeEqual(query.state as string, state)) {
        setResponseStatus(event, 400);
        return { error: ApiError.INVALID_INPUT } as ApiResponse;
    }

    const email: string | undefined = oidcTest
        ? await OIDCService.getUserEmail(event, oidcTest.configUrl, oidcTest.clientId, oidcTest.clientSecret)
        : await OIDCService.validateUser(event);

    // Single use, whatever the outcome
    session.data.codeVerifier = undefined;
    session.data.state = undefined;
    session.data.oidcTest = undefined;

    if (oidcTest) {
        await sessionService.save(event);
        setHeader(event, 'Content-Type', 'text/html');
        return `
    <html>
      <body>
        <script>
          const channel = new BroadcastChannel('oidc-test');
          channel.postMessage({
            type: 'oidc-test-result',
            success: ${email ? 'true' : 'false'},
            email: ${(JSON.stringify(email) ?? 'null').replace(/</g, '\\u003c')}
          });
          setTimeout(() => window.close(), 500);
        </script>
        <p>${email ? 'You can close this tab.' : 'The OIDC test failed, check the iPlayarr logs. You can close this tab.'}</p>
      </body>
    </html>
`;
    }

    const allowedEmails = ((await configService.getParameter(IplayarrParameter.OIDC_ALLOWED_EMAILS)) || '')
        .split(',')
        .map((allowed) => allowed.trim().toLowerCase())
        .filter(Boolean);

    if (!email || !allowedEmails.includes(email.toLowerCase())) {
        await sessionService.save(event);
        setResponseStatus(event, 401);
        return { error: ApiError.INVALID_CREDENTIALS } as ApiResponse;
    }

    await sessionService.regenerate(event);
    session.data.user = { username: email };
    await sessionService.save(event);
    return sendRedirect(event, withBasePath('/queue'));
});
