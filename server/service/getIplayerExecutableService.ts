import { listFormat } from '../constants/iPlayarrConstants';
import { SpawnExecutable } from '../types/GetIplayer/SpawnExecutable';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { IPlayerSearchResult } from '../types/IPlayerSearchResult';
import { IPlayerProgramMetadata } from '../types/responses/IPlayerMetadataResponse';
import { Synonym } from '../types/Synonym';
import { stripLeadingDashes } from '../utils/security';
import { calculateSeasonAndEpisode, createNZBName, parseEpisodeDetailStrings } from '../utils/Utils';
import configService from './configService';
import synonymService from './synonymService';

export class GetIplayerExecutableService {
    async getIPlayerExec(): Promise<SpawnExecutable> {
        const fullExec: string = (await configService.getParameter(IplayarrParameter.GET_IPLAYER_EXEC)) as string;
        // Commands are run without a shell, so split the configured command ourselves: quotes group words
        // (for paths with spaces) and are then dropped, as a shell would have done.
        const args: string[] = (fullExec?.match(/(?:[^\s"]+|"[^"]*")+/g) ?? ['get_iplayer']).map((arg) =>
            arg.replaceAll('"', '')
        );

        const exec: string = args.shift() as string;

        args.push('--encoding-console-out');
        args.push('UTF-8');

        const cacheLocation = process.env.CACHE_LOCATION;
        if (cacheLocation) {
            args.push('--profile-dir');
            args.push(cacheLocation);
        }

        return {
            exec,
            args,
        };
    }

    async #getQualityParam(): Promise<string> {
        const videoQuality = (await configService.getParameter(IplayarrParameter.VIDEO_QUALITY)) as string;
        return `--tv-quality=${videoQuality},hd,sd,web,mobile`;
    }

    async getAllDownloadParameters(pid: string, directory: string): Promise<SpawnExecutable> {
        const { exec, args } = await this.getIPlayerExec();
        const additionalParamsString: string = (await configService.getParameter(
            IplayarrParameter.ADDITIONAL_IPLAYER_DOWNLOAD_PARAMS
        )) as string;
        const additionalParams: string[] = additionalParamsString
            ? additionalParamsString.split(' ').filter(Boolean)
            : [];

        const allArgs: string[] = [
            ...args,
            ...additionalParams,
            await this.#getQualityParam(),
            '--output',
            directory,
            '--overwrite',
            '--force',
            '--log-progress',
            `--pid=${pid}`,
        ];

        return {
            exec,
            args: allArgs,
        };
    }

    async getSearchParameters(term: string, synonym?: Synonym) {
        const { exec, args } = await this.getIPlayerExec();
        const exemptionArgs: string[] = [];
        if (synonym && synonym.exemptions) {
            const exemptions = synonym.exemptions.split(',');
            for (const exemption of exemptions) {
                exemptionArgs.push('--exclude');
                exemptionArgs.push(exemption.trim());
            }
        }
        if (term == '*') {
            const rssHours: string = (await configService.getParameter(IplayarrParameter.RSS_FEED_HOURS)) as string;
            args.push('--available-since');
            args.push(rssHours);
        }
        // The term is a positional argument: it must never be read as an option
        const allArgs = [...args, '--listformat', listFormat, ...exemptionArgs, stripLeadingDashes(term) || '*'];

        return {
            exec,
            args: allArgs,
        };
    }

    async parseResults(term: string, data: any, sizeFactor: number): Promise<IPlayerSearchResult[]> {
        const results: IPlayerSearchResult[] = [];
        const lines: string[] = data.toString().split('\n');
        for (const line of lines) {
            if (line.startsWith('RESULT|:|')) {
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                const [_, pid, rawTitle, seriesStr, episodeStr, number, channel, durationStr, onlineFrom, epTitle] =
                    line.split('|:|');
                const [title, episodeNum, seriesNum] = parseEpisodeDetailStrings(rawTitle, episodeStr, seriesStr);
                const duration = durationStr != '' ? parseInt(durationStr) : undefined;
                const [type, episode, episodeTitle, series] = await calculateSeasonAndEpisode({
                    type: 'episode',
                    pid,
                    title: episodeNum != null || epTitle != '' ? epTitle : title,
                    position: episodeNum,
                    display_title: {
                        title,
                        subtitle: epTitle,
                    },
                    parent:
                        episodeNum != null || epTitle != ''
                            ? {
                                  programme: {
                                      type: 'series',
                                      position: seriesNum,
                                  },
                              }
                            : undefined,
                } as IPlayerProgramMetadata);
                results.push({
                    pid,
                    title,
                    channel,
                    number: parseInt(number),
                    request: { term, line },
                    episode,
                    series,
                    type,
                    size: duration == null || isNaN(duration) ? undefined : Math.floor(duration * sizeFactor),
                    pubDate: onlineFrom ? new Date(onlineFrom) : undefined,
                    episodeTitle,
                });
            }
        }
        return results;
    }

    async processCompletedSearch(results: IPlayerSearchResult[], synonym?: Synonym): Promise<IPlayerSearchResult[]> {
        for (const result of results) {
            const resultSynonym = synonym ?? (await synonymService.getSynonym(result.title));
            result.nzbName = await createNZBName(result, resultSynonym);
        }
        return results;
    }
}

export default new GetIplayerExecutableService();
