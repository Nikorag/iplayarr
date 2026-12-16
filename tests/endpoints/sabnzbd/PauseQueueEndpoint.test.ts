import pause, { ResumeQueueEndpoint } from '../../../server/endpoints/sabnzbd/PauseQueueEndpoint';
import queueService from '../../../server/service/queueService';

jest.mock('../../../server/service/queueService');

describe('mode=pause and mode=resume', () => {
    it('pauses the whole queue', async () => {
        expect(await pause()).toEqual({ status: true });
        expect(queueService.pauseQueue).toHaveBeenCalled();
    });

    it('resumes the whole queue', async () => {
        expect(await ResumeQueueEndpoint()).toEqual({ status: true });
        expect(queueService.resumeQueue).toHaveBeenCalled();
    });
});
