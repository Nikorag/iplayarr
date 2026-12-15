import { getQuery, H3Event, readMultipartFormData, setResponseStatus } from 'h3';
import { Parser } from 'xml2js';

import nzbFacade from '../../facade/nzbFacade';
import appService from '../../service/appService';
import loggingService from '../../service/loggingService';
import queueService from '../../service/queueService';
import { isVodPid } from '../../service/vod/vodArrService';
import vodDownloadService from '../../service/vod/vodDownloadService';
import { App } from '../../types/App';
import { AppType } from '../../types/AppType';
import { VideoType } from '../../types/IPlayerSearchResult';
import { UploadedFile } from '../../types/UploadedFile';
import { isValidPid } from '../../utils/security';

interface NZBDetails {
    pid: string;
    nzbName: string;
    type: VideoType;
    appId?: string;
}

/** What an uploaded NZB turned out to be: one of ours, a real usenet NZB (with its name, if it has one), or unreadable. */
type ParsedNZB = { kind: 'iplayarr'; details: NZBDetails } | { kind: 'foreign'; nzbName?: string } | { kind: 'invalid' };

const fail = (event: H3Event, status: number, error: string) => {
    setResponseStatus(event, status);
    return { status: false, error };
};

async function getUploadedFiles(event: H3Event): Promise<UploadedFile[]> {
    const parts = (await readMultipartFormData(event)) ?? [];
    return parts
        .filter(({ filename }) => filename !== undefined)
        .map(({ name, filename, type, data }) => ({
            fieldname: name ?? '',
            originalname: filename as string,
            mimetype: type ?? 'application/octet-stream',
            buffer: data,
        }));
}

export default async (event: H3Event) => {
    const files = await getUploadedFiles(event);
    if (files.length === 0) {
        return fail(event, 400, 'No NZB file was uploaded');
    }

    const parsed = await Promise.all(files.map((file) => parseNZB(file.buffer.toString('utf-8'))));

    // Sonarr/Radarr send every usenet grab to whichever download client they picked, so an NZB that isn't one of
    // iPlayarr's is passed on, whole, to a real NZB client if one has been set up.
    const foreign = parsed.find((nzb) => nzb.kind !== 'iplayarr');
    if (foreign) {
        return forward(event, files, foreign.kind === 'foreign' ? foreign.nzbName : undefined);
    }

    // SABnzbd's addfile takes the category as `cat`; '*' (or none) means the default
    const { cat } = getQuery(event);
    const category = typeof cat === 'string' && cat.trim() !== '' && cat.trim() !== '*' ? cat.trim() : undefined;

    const pids: string[] = [];
    for (const nzb of parsed) {
        if (nzb.kind === 'iplayarr') {
            const { pid, nzbName, type, appId } = nzb.details;
            if (isVodPid(pid)) {
                if (!(await vodDownloadService.enqueueFromArr(pid, nzbName, type, appId, category))) {
                    return fail(event, 404, `'${nzbName}' is no longer available from its VOD source`);
                }
            } else {
                queueService.addToQueue(pid, nzbName, type, appId, category);
            }
            pids.push(pid);
        }
    }

    return {
        status: true,
        nzo_ids: pids,
    };
};

async function forward(event: H3Event, files: UploadedFile[], nzbName?: string) {
    const nzbApps: App[] = (await appService.getAllApps())
        .filter(({ type }) => type == AppType.NZBGET || type == AppType.SABNZBD)
        .sort((a, b) => (a.priority as number) - (b.priority as number));

    if (nzbApps.length === 0) {
        const message =
            `Received an NZB that was not created by iPlayarr${nzbName ? ` (${nzbName})` : ''} and there is no NZB client to pass it to. ` +
            'Add your SABnzbd/NZBGet as an app in iPlayarr, or stop Sonarr/Radarr using the iPlayarr download client for other indexers (for example with a tag).';
        loggingService.error(message);
        return fail(event, 500, message);
    }

    for (const nzbApp of nzbApps) {
        try {
            const validApp = await nzbFacade.testConnection(
                nzbApp.type.toString(),
                nzbApp.url,
                nzbApp.api_key,
                nzbApp.username,
                nzbApp.password
            );
            if (validApp !== true) {
                loggingService.error(`Could not reach ${nzbApp.name} to forward an NZB: ${validApp || 'connection test failed'}`);
                continue;
            }
            const response = await nzbFacade.addFile(nzbApp, files, nzbName);
            setResponseStatus(event, response.status);
            return response.data;
        } catch (nzbErr: any) {
            loggingService.error(`Forwarding an NZB to ${nzbApp.name} failed: ${nzbErr?.message ?? nzbErr}`);
        }
    }
    return fail(
        event,
        502,
        `Received an NZB that was not created by iPlayarr${nzbName ? ` (${nzbName})` : ''} but none of the configured NZB clients accepted it`
    );
}

const metaValue = (meta: any[] | undefined, type: string, textNode: boolean = false): string | undefined => {
    const entry = meta?.find((item: any) => item?.$?.type === type);
    return textNode ? entry?._ : entry?.$?._;
};

async function parseNZB(xml: string): Promise<ParsedNZB> {
    let result: any;
    try {
        // A parser per file: a shared one keeps state between documents
        result = await new Parser().parseStringPromise(xml);
    } catch {
        return { kind: 'invalid' };
    }
    const head = result?.nzb?.head?.[0];
    if (!result?.nzb) {
        return { kind: 'invalid' };
    }
    const meta: any[] | undefined = Array.isArray(head?.meta) ? head.meta : undefined;
    const pid: unknown = head?.title?.[0];
    const nzbName = metaValue(meta, 'nzbName');

    // iPlayarr's own NZBs carry the programme id as the title; real ones have no title in their head at all
    if (typeof pid !== 'string' || !nzbName || !isValidPid(pid)) {
        return { kind: 'foreign', nzbName: metaValue(meta, 'name', true) };
    }

    return {
        kind: 'iplayarr',
        details: {
            pid,
            nzbName,
            type: (metaValue(meta, 'type') as VideoType) ?? VideoType.TV,
            appId: metaValue(meta, 'app'),
        },
    };
}
