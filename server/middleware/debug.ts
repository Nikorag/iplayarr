import { defineEventHandler, getRequestHeader, getRequestHeaders, readBody } from 'h3';

import configService from '../service/configService';
import loggingService from '../service/loggingService';
import { IplayarrParameter } from '../types/IplayarrParameters';

const parsedContentTypes = ['application/json', 'application/x-www-form-urlencoded'];
const REDACTED = '[redacted]';
const secretHeaders = ['cookie', 'authorization', 'x-api-key'];
const secretField = /pass|secret|token|api_?key|^key$/i;

// Debug logs are written to disk and pushed to the browser, so credentials must not end up in them
export const redactUrl = (url: string): string => url.replace(/([?&](?:apikey|key|token)=)[^&]*/gi, `$1${REDACTED}`);

export const redactHeaders = (headers: Record<string, string | undefined>): Record<string, string | undefined> =>
    Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name, secretHeaders.includes(name.toLowerCase()) ? REDACTED : value])
    );

export const redactBody = (body: unknown): unknown => {
    if (Array.isArray(body)) {
        return body.map(redactBody);
    }
    if (body && typeof body === 'object') {
        return Object.fromEntries(
            Object.entries(body).map(([key, value]) => [key, secretField.test(key) ? REDACTED : redactBody(value)])
        );
    }
    return body;
};

export default defineEventHandler(async (event) => {
    // Checked up front so that nothing is read or formatted for every request when debug logging is off
    if ((await configService.getParameter(IplayarrParameter.DEBUG))?.toLowerCase() !== 'true') {
        return;
    }
    loggingService.debug('Request received:');
    loggingService.debug('Method:', event.method);
    loggingService.debug('URL:', redactUrl(event.path));
    loggingService.debug('Headers:', redactHeaders(getRequestHeaders(event)));
    const contentType = getRequestHeader(event, 'content-type') ?? '';
    if (parsedContentTypes.some((type) => contentType.startsWith(type))) {
        loggingService.debug('Body:', redactBody(await readBody(event).catch(() => undefined)));
    }
});
