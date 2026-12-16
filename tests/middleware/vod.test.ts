import request from 'supertest';

import vodGate from '../../server/middleware/vod';
import configService from '../../server/service/configService';
import { nodeApp } from '../helpers/h3';

jest.mock('../../server/service/configService');

const app = nodeApp([['get', '/**', async (event: any) => (await vodGate(event)) ?? { reached: true }]]);

describe('VOD feature gate', () => {
    const setEnabled = (value?: string) => (configService.getParameter as jest.Mock).mockResolvedValue(value);

    it('hides the VOD API and playback links while disabled, including by default', async () => {
        for (const value of ['false', undefined]) {
            setEnabled(value);
            expect((await request(app).get('/json-api/vod/sources')).status).toBe(404);
            expect((await request(app).get('/vod/play/abc?t=x')).status).toBe(404);
        }
    });

    it('lets them through once enabled, and never touches other routes', async () => {
        setEnabled('true');
        expect((await request(app).get('/json-api/vod/sources')).body).toEqual({ reached: true });
        expect((await request(app).get('/vod/play/abc')).body).toEqual({ reached: true });
        setEnabled('false');
        expect((await request(app).get('/json-api/config')).body).toEqual({ reached: true });
        expect((await request(app).get('/json-api/search')).body).toEqual({ reached: true });
    });
});
