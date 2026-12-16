import queueService from '../../service/queueService';
import { TrueFalseResponse } from '../../types/responses/sabnzbd/TrueFalseResponse';

/** SABnzbd's `mode=pause`: no new downloads start until `mode=resume` */
export default async (): Promise<TrueFalseResponse> => {
    queueService.pauseQueue();
    return { status: true } as TrueFalseResponse;
};

export const ResumeQueueEndpoint = async (): Promise<TrueFalseResponse> => {
    await queueService.resumeQueue();
    return { status: true } as TrueFalseResponse;
};
