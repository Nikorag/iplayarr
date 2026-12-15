import { VodDownloadMode } from './VodTypes';

/** What a queue entry needs to know to fetch (or point at) one VOD item. No provider specifics, no URLs. */
export interface VodJob {
    itemId: string;
    sourceItemId: string;
    episodeId?: string;
    mode: VodDownloadMode;
    /** Grabbed by Sonarr/Radarr: always FFmpeg, saved flat as <release name>.<ext> so they can import it */
    arr?: boolean;
    /** Where the result ended up, relative to the complete directory */
    output?: string;
}
