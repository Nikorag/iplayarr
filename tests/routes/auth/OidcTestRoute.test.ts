import request from 'supertest';

import oidcTest from '../../../server/routes/auth/oidc/test.post';
import OIDCService from '../../../server/service/auth/OIDCService';
import sessionService from '../../../server/service/auth/sessionService';
import { nodeApp } from '../../helpers/h3';

jest.mock('../../../server/service/auth/OIDCService', () => ({
    __esModule: true,
    default: { oidcConnection: jest.fn() },
}));
jest.mock('../../../server/service/auth/sessionService', () => ({
    __esModule: true,
    default: { getUser: jest.fn() },
}));

const body = {
    OIDC_CONFIG_URL: 'https://idp.example.com/.well-known/openid-configuration',
    OIDC_CLIENT_ID: 'client',
    OIDC_CLIENT_SECRET: 'secret',
    OIDC_CALLBACK_HOST: 'https://iplayarr.example.com',
};

describe('POST /auth/oidc/test', () => {
    const app = nodeApp([['post', '/test', oidcTest]]);

    beforeEach(() => jest.clearAllMocks());

    it('refuses anyone who is not logged in, without contacting the provider', async () => {
        (sessionService.getUser as jest.Mock).mockResolvedValue(undefined);

        const res = await request(app).post('/test').send(body);

        expect(res.status).toBe(401);
        expect(OIDCService.oidcConnection).not.toHaveBeenCalled();
    });

    it('redirects a logged in user to the provider', async () => {
        (sessionService.getUser as jest.Mock).mockResolvedValue({ username: 'admin' });
        (OIDCService.oidcConnection as jest.Mock).mockResolvedValue('https://idp.example.com/authorize?state=abc');

        const res = await request(app).post('/test').send(body);

        expect(res.status).toBe(302);
        expect(res.headers.location).toBe('https://idp.example.com/authorize?state=abc');
        expect(OIDCService.oidcConnection).toHaveBeenCalledWith(
            expect.anything(),
            body.OIDC_CONFIG_URL,
            'client',
            'secret',
            body.OIDC_CALLBACK_HOST,
            'test'
        );
    });

    it.each(['file:///etc/passwd', 'not a url', '', 'gopher://internal'])('rejects the discovery URL %p', async (url) => {
        (sessionService.getUser as jest.Mock).mockResolvedValue({ username: 'admin' });

        const res = await request(app).post('/test').send({ ...body, OIDC_CONFIG_URL: url });

        expect(res.status).toBe(400);
        expect(OIDCService.oidcConnection).not.toHaveBeenCalled();
    });

    it('reports an unreachable provider as an error rather than crashing', async () => {
        (sessionService.getUser as jest.Mock).mockResolvedValue({ username: 'admin' });
        (OIDCService.oidcConnection as jest.Mock).mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));

        const res = await request(app).post('/test').send(body);

        expect(res.status).toBe(502);
    });
});
