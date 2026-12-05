import { redactBody, redactHeaders, redactUrl } from '../../server/middleware/debug';

jest.mock('../../server/service/configService', () => ({ __esModule: true, default: { getParameter: jest.fn() } }));
jest.mock('../../server/service/loggingService', () => ({ __esModule: true, default: { debug: jest.fn() } }));

describe('debug middleware redaction', () => {
    it('hides the API key in a logged URL', () => {
        expect(redactUrl('/api?mode=queue&apikey=supersecret&output=json')).toBe(
            '/api?mode=queue&apikey=[redacted]&output=json'
        );
        expect(redactUrl('/api?apikey=supersecret')).toBe('/api?apikey=[redacted]');
        expect(redactUrl('/json-api/search?q=apikey')).toBe('/json-api/search?q=apikey');
    });

    it('hides session cookies and authorisation headers', () => {
        expect(
            redactHeaders({ Cookie: 'iplayarr.sid=abc', authorization: 'Bearer abc', accept: 'application/json' })
        ).toEqual({ Cookie: '[redacted]', authorization: '[redacted]', accept: 'application/json' });
    });

    it('hides passwords, secrets and keys anywhere in a body', () => {
        expect(
            redactBody({
                username: 'admin',
                password: 'hunter2',
                AUTH_PASSWORD: 'hunter2',
                OIDC_CLIENT_SECRET: 's3cret',
                API_KEY: 'abc',
                key: 'reset-token',
                nested: [{ api_key: 'abc', name: 'Sonarr' }],
            })
        ).toEqual({
            username: 'admin',
            password: '[redacted]',
            AUTH_PASSWORD: '[redacted]',
            OIDC_CLIENT_SECRET: '[redacted]',
            API_KEY: '[redacted]',
            key: '[redacted]',
            nested: [{ api_key: '[redacted]', name: 'Sonarr' }],
        });
        expect(redactBody(undefined)).toBeUndefined();
    });
});
