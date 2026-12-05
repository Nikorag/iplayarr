import { getQuery, H3Event, setResponseStatus } from 'h3';

import iplayerDetailsService from '../../service/iplayerDetailsService';
import queueService from '../../service/queueService';
import { VideoType } from '../../types/IPlayerSearchResult';
import { IPlayerMetadataResponse } from '../../types/responses/IPlayerMetadataResponse';
import { isValidPid } from '../../utils/security';

export default async (event: H3Event) => {
    const { pid } = getQuery(event) as any;
    if (!isValidPid(pid)) {
        setResponseStatus(event, 400);
        return { status: false, error: 'Invalid programme id' };
    }

    const metadata: IPlayerMetadataResponse | undefined = await iplayerDetailsService.getMetadata(pid);
    let name: string = '';
    let type: VideoType = VideoType.TV;
    if (metadata?.programme.display_title) {
        type = getType(metadata);
        const { title, subtitle } = metadata.programme.display_title;
        name = `${title}${type == VideoType.TV && subtitle ? `.${subtitle}` : ''}`;
        name = name.replaceAll('.', '_');
        name = name.replaceAll(' ', '.');
    }

    queueService.addToQueue(pid, name, type);

    return { status: true };
};

function getType(metadata: IPlayerMetadataResponse): VideoType {
    if (metadata.programme.categories) {
        const formatCategory = metadata.programme.categories.find(({ type }) => type == 'format');
        if (formatCategory && formatCategory.key == 'films') {
            return VideoType.MOVIE;
        }
    }
    return VideoType.TV;
}
