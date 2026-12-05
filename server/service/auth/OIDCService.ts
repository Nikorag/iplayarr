import { getRequestURL, H3Event } from 'h3';
import * as client from 'openid-client';

import { IplayarrParameter } from '../../types/IplayarrParameters';
import { withBasePath } from '../../utils/basePath';
import configService from '../configService';
import loggingService from '../loggingService';
import sessionService from './sessionService';

export interface OidcProvider {
    configUrl: string;
    clientId: string;
    clientSecret: string;
}

class OIDCService {
    /**
     * Starts an authorisation code flow and returns the provider URL to send the browser to. In 'test' mode the
     * provider details being tried out are remembered in the session for the callback; they are never put in the URL.
     */
    async oidcConnection(
        event: H3Event,
        configUrl: string,
        clientId: string,
        clientSecret: string,
        callback_host: string,
        mode: 'login' | 'test' = 'login'
    ): Promise<string> {
        const config: client.Configuration = await client.discovery(new URL(configUrl), clientId, clientSecret);

        const session = await sessionService.get(event);
        const codeVerifier = client.randomPKCECodeVerifier();
        session.data.codeVerifier = codeVerifier;
        const code_challenge = await client.calculatePKCECodeChallenge(codeVerifier);
        const state = client.randomState();
        session.data.state = state;
        session.data.oidcTest = mode === 'test' ? { configUrl, clientId, clientSecret } : undefined;
        await sessionService.save(event);

        const parameters: Record<string, string> = {
            redirect_uri: `${callback_host}${withBasePath('/auth/oidc/callback')}`,
            scope: 'openid profile email',
            code_challenge,
            code_challenge_method: 'S256',
            state,
        };

        return client.buildAuthorizationUrl(config, parameters).toString();
    }

    async getAuthURL(event: H3Event): Promise<string | undefined> {
        const [configUrl, clientId, clientSecret, callbackHost] = (await configService.getParameters(
            IplayarrParameter.OIDC_CONFIG_URL,
            IplayarrParameter.OIDC_CLIENT_ID,
            IplayarrParameter.OIDC_CLIENT_SECRET,
            IplayarrParameter.OIDC_CALLBACK_HOST
        )) as string[];

        return await this.oidcConnection(event, configUrl, clientId, clientSecret, callbackHost);
    }

    /** Completes the flow against the given provider and returns the user's email, if the provider vouches for it. */
    async getUserEmail(event: H3Event, configUrl: string, clientId: string, clientSecret: string): Promise<string | undefined> {
        try {
            const config: client.Configuration = await client.discovery(new URL(configUrl), clientId, clientSecret);

            const { data: sessionData } = await sessionService.get(event);
            if (!sessionData.codeVerifier || !sessionData.state) {
                return;
            }
            const tokens: client.TokenEndpointResponse = await client.authorizationCodeGrant(
                config,
                new URL(getRequestURL(event).toString()),
                {
                    pkceCodeVerifier: sessionData.codeVerifier,
                    expectedState: sessionData.state,
                }
            );

            const protectedResourceResponse: Response = await client.fetchProtectedResource(
                config,
                tokens.access_token,
                new URL(config.serverMetadata().userinfo_endpoint!),
                'GET'
            );

            const { email, email_verified } = await protectedResourceResponse.json();
            // Providers that report verification must have verified it: an unverified address proves nothing
            if (email_verified === false || email_verified === 'false') {
                loggingService.error(`OIDC login rejected: the provider reports ${email} as unverified`);
                return;
            }
            return typeof email === 'string' ? email : undefined;
        } catch (e: any) {
            loggingService.error(`OIDC validation error: ${e?.message ?? e}`);
            return;
        }
    }

    /** Completes a login against the configured provider. */
    async validateUser(event: H3Event): Promise<string | undefined> {
        const [configUrl, clientId, clientSecret] = (await configService.getParameters(
            IplayarrParameter.OIDC_CONFIG_URL,
            IplayarrParameter.OIDC_CLIENT_ID,
            IplayarrParameter.OIDC_CLIENT_SECRET
        )) as string[];
        if (!configUrl || !clientId) {
            return;
        }
        return this.getUserEmail(event, configUrl, clientId, clientSecret);
    }
}

export default new OIDCService();
