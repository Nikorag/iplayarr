import { ChildProcess } from 'child_process';

import { DownloadDetails } from './DownloadDetails';
import { VideoType } from './IPlayerSearchResult';
import { QueueEntryStatus } from './responses/sabnzbd/QueueResponse';
import { VodJob } from './vod/VodJob';

export interface QueueEntry {
    pid: string;
    status: QueueEntryStatus;
    process?: ChildProcess;
    details?: DownloadDetails;
    nzbName: string;
    type: VideoType;
    appId?: string;
    failMessage?: string;
    /** Set for downloads from a VOD source; BBC downloads leave it empty */
    vod?: VodJob;
    /** Informational, e.g. that a STRM file was created rather than media downloaded */
    note?: string;
}
