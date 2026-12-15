import request from 'supertest';

import AddFileEndpoint from '../../../server/endpoints/sabnzbd/AddFileEndpoint';
import nzbFacade from '../../../server/facade/nzbFacade';
import appService from '../../../server/service/appService';
import queueService from '../../../server/service/queueService';
import { AppType } from '../../../server/types/AppType';
import { nodeApp } from '../../helpers/h3';

jest.mock('../../../server/facade/nzbFacade');
jest.mock('../../../server/service/appService');
jest.mock('../../../server/service/queueService');

const app = nodeApp([['post', '/', AddFileEndpoint]]);

const iplayarrNzb = `<?xml version="1.0" encoding="UTF-8"?>
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">
  <head>
    <title>m001abcd</title>
    <meta type="nzbName" _="Test.Show"/>
    <meta type="type" _="tv"/>
    <meta type="app" _="app1"/>
  </head>
</nzb>`;

const realNzb = `<?xml version="1.0" encoding="UTF-8"?>
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><head><meta type="name">Some.Usenet.Release</meta></head></nzb>`;

const headlessNzb = `<?xml version="1.0" encoding="UTF-8"?>
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file poster="a" date="1" subject="x"><groups><group>alt.binaries.x</group></groups></file></nzb>`;

describe('AddFileEndpoint', () => {
    beforeEach(() => jest.clearAllMocks());

    it('queues an iPlayarr NZB uploaded as multipart form data', async () => {
        const res = await request(app).post('/').attach('name', Buffer.from(iplayarrNzb), 'Test.Show.nzb');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: true, nzo_ids: ['m001abcd'] });
        expect(queueService.addToQueue).toHaveBeenCalledWith('m001abcd', 'Test.Show', 'tv', 'app1', undefined);
    });

    it('keeps the category the download was added with, ignoring the default one', async () => {
        await request(app).post('/?cat=tv').attach('name', Buffer.from(iplayarrNzb), 'Test.Show.nzb');
        expect(queueService.addToQueue).toHaveBeenLastCalledWith('m001abcd', 'Test.Show', 'tv', 'app1', 'tv');

        await request(app).post('/?cat=*').attach('name', Buffer.from(iplayarrNzb), 'Test.Show.nzb');
        expect(queueService.addToQueue).toHaveBeenLastCalledWith('m001abcd', 'Test.Show', 'tv', 'app1', undefined);
    });

    it('forwards a real NZB to the first working NZB app, passing the upload through', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([
            { type: AppType.SABNZBD, priority: 2, url: 'http://b', name: 'b' },
            { type: AppType.RADARR, priority: 0, url: 'http://r', name: 'r' },
            { type: AppType.NZBGET, priority: 1, url: 'http://a', name: 'a' },
        ]);
        (nzbFacade.testConnection as jest.Mock).mockResolvedValue(true);
        (nzbFacade.addFile as jest.Mock).mockResolvedValue({ status: 200, data: { status: true } });

        const res = await request(app).post('/').attach('name', Buffer.from(realNzb), 'Real.Release.nzb');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: true });
        expect(queueService.addToQueue).not.toHaveBeenCalled();

        const [forwardedApp, files, nzbName] = (nzbFacade.addFile as jest.Mock).mock.calls[0];
        expect(forwardedApp.url).toBe('http://a');
        expect(nzbName).toBe('Some.Usenet.Release');
        expect(files).toHaveLength(1);
        expect(files[0].originalname).toBe('Real.Release.nzb');
        expect(files[0].buffer.toString()).toBe(realNzb);
    });

    it('returns a 500 when a real NZB cannot be forwarded anywhere', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([]);

        const res = await request(app).post('/').attach('name', Buffer.from(realNzb), 'Real.Release.nzb');

        expect(res.status).toBe(500);
        expect(res.body.status).toBe(false);
        expect(res.body.error).toContain('was not created by iPlayarr (Some.Usenet.Release)');
        expect(res.body.error).toContain('no NZB client to pass it to');
    });

    it('forwards a real NZB that has no head section rather than crashing on it', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([
            { type: AppType.SABNZBD, priority: 1, url: 'http://a', name: 'a' },
        ]);
        (nzbFacade.testConnection as jest.Mock).mockResolvedValue(true);
        (nzbFacade.addFile as jest.Mock).mockResolvedValue({ status: 200, data: { status: true } });

        const res = await request(app).post('/').attach('name', Buffer.from(headlessNzb), 'Headless.nzb');

        expect(res.status).toBe(200);
        expect(nzbFacade.addFile).toHaveBeenCalledTimes(1);
    });

    it('skips an NZB app whose connection test reports an error and tries the next', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([
            { type: AppType.SABNZBD, priority: 1, url: 'http://down', name: 'down' },
            { type: AppType.SABNZBD, priority: 2, url: 'http://up', name: 'up' },
        ]);
        // A failed test resolves with the error message, which must not be mistaken for success
        (nzbFacade.testConnection as jest.Mock).mockResolvedValueOnce('connect ECONNREFUSED').mockResolvedValueOnce(true);
        (nzbFacade.addFile as jest.Mock).mockResolvedValue({ status: 200, data: { status: true } });

        const res = await request(app).post('/').attach('name', Buffer.from(realNzb), 'Real.Release.nzb');

        expect(res.status).toBe(200);
        expect((nzbFacade.addFile as jest.Mock).mock.calls[0][0].url).toBe('http://up');
    });

    it('returns a 502 when no configured NZB client accepts a real NZB', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([
            { type: AppType.SABNZBD, priority: 1, url: 'http://down', name: 'down' },
        ]);
        (nzbFacade.testConnection as jest.Mock).mockResolvedValue(false);

        const res = await request(app).post('/').attach('name', Buffer.from(realNzb), 'Real.Release.nzb');

        expect(res.status).toBe(502);
        expect(nzbFacade.addFile).not.toHaveBeenCalled();
    });

    it('rejects an upload with no file in it', async () => {
        const res = await request(app).post('/').field('something', 'else');

        expect(res.status).toBe(400);
        expect(res.body.status).toBe(false);
        expect(queueService.addToQueue).not.toHaveBeenCalled();
    });

    it('does not queue an NZB whose title is not a programme id', async () => {
        (appService.getAllApps as jest.Mock).mockResolvedValue([]);
        const traversal = iplayarrNzb.replace('m001abcd', '../../etc');

        const res = await request(app).post('/').attach('name', Buffer.from(traversal), 'Bad.nzb');

        expect(res.status).toBe(500);
        expect(queueService.addToQueue).not.toHaveBeenCalled();
    });
});
