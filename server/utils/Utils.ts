import bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import { getRequestProtocol, getRequestURL, H3Event } from 'h3';
import Handlebars from 'handlebars';
import { deromanize } from 'romans';
import { pipeline as pipelineAsync } from 'stream/promises';

import { episodeRegex, getIplayerSeriesRegex, nativeSeriesRegex } from '../constants/iPlayarrConstants';
import appService from '../service/appService';
import configService from '../service/configService';
import SkyhookService from '../service/skyhook/SkyhookService';
import { FilenameTemplateContext } from '../types/FilenameTemplateContext';
import { IplayarrParameter } from '../types/IplayarrParameters';
import { IPlayerDetails } from '../types/IPlayerDetails';
import { IPlayerSearchResult, VideoType } from '../types/IPlayerSearchResult';
import { QualityProfile, qualityProfiles } from '../types/QualityProfiles';
import { IPlayerProgramMetadata } from '../types/responses/IPlayerMetadataResponse';
import { Synonym } from '../types/Synonym';
import { getBasePath } from './basePath';
import { sonarrNumbering } from './episodeNumbering';

const removeUnsafeCharsRegex = /[^a-zA-Z0-9\s\\/._-]/g;

// Compiling a template is far more expensive than running it, and the same one or two are used for every result
const compiledTemplates = new Map<string, HandlebarsTemplateDelegate>();

function compileTemplate(template: string): HandlebarsTemplateDelegate {
    let compiled = compiledTemplates.get(template);
    if (!compiled) {
        if (compiledTemplates.size >= 20) {
            compiledTemplates.clear();
        }
        compiled = Handlebars.compile(template);
        compiledTemplates.set(template, compiled);
    }
    return compiled;
}

export async function createNZBName(result: IPlayerSearchResult | IPlayerDetails, synonym?: Synonym) {
    const templateKey: IplayarrParameter =
        result.type == VideoType.MOVIE
            ? IplayarrParameter.MOVIE_FILENAME_TEMPLATE
            : IplayarrParameter.TV_FILENAME_TEMPLATE;
    const template = (await configService.getParameter(templateKey)) as string;
    const qualityProfile = await getQualityProfile();
    const title = result.title.trim();

    const numbering = sonarrNumbering(result, synonym);
    const numbered = numbering.season != null && numbering.episode != null;
    let season: string | undefined = undefined;
    if (numbered) {
        season = numbering.season!.toString().padStart(2, '0');
    } else {
        if (result.type == VideoType.TV && synonym?.seasonOffset && synonym.seasonOffset > 0) {
            season = (synonym.seasonOffset).toString().padStart(2, '0');
        } else {
            season = '00';
        }
    }

    return compileTemplate(template)({
        title: title.replaceAll(removeUnsafeCharsRegex, ''),
        season,
        episode:
            numbered
                ? numbering.episode!.toString().padStart(2, '0')
                : result.type == VideoType.TV
                    ? '00'
                    : undefined,
        episodeTitle: result.episodeTitle?.trim().replaceAll(removeUnsafeCharsRegex, ''),
        synonym:
            synonym?.target.trim().toLowerCase() === title.toLowerCase()
                ? (synonym.filenameOverride ?? synonym.from)?.trim().replaceAll(removeUnsafeCharsRegex, '')
                : undefined,
        quality: qualityProfile.quality,
    } as FilenameTemplateContext)
        .replaceAll(/[\s/]|[\s\\-_]{2,}/g, '.')
        .replaceAll(/\.{2,}/g, '.');
}

export function getBaseUrl(event: H3Event): string {
    const protocol = getRequestProtocol(event, { xForwardedProto: false });
    return `${protocol}://${getRequestURL(event).hostname}:${event.node.req.socket.localPort}${getBasePath()}`;
}

const BCRYPT_SALT_ROUNDS = 10;
const MD5_HEX_REGEX = /^[a-f0-9]{32}$/;

/** @deprecated Use hashPassword instead. Retained only for migrating legacy MD5 hashes. */
export function md5(input: string): string {
    return crypto.createHash('md5').update(input).digest('hex');
}

export async function hashPassword(plaintext: string): Promise<string> {
    return bcrypt.hash(plaintext, BCRYPT_SALT_ROUNDS);
}

export async function comparePassword(plaintext: string, hash: string): Promise<boolean> {
    return bcrypt.compare(plaintext, hash);
}

export function isLegacyMD5Hash(value: string): boolean {
    return MD5_HEX_REGEX.test(value);
}

/** The address download links should point at: the one the app was told to reach iPlayarr on, else this request's. */
export async function getNZBDownloadBaseUrl(event: H3Event, app?: string): Promise<string> {
    if (app) {
        const appObj = await appService.getApp(app);
        if (appObj) {
            const useSSL = typeof appObj.iplayarr.useSSL === 'boolean' ? appObj.iplayarr.useSSL : appObj.iplayarr.useSSL === 'true';
            return `${useSSL ? 'https' : 'http'}://${appObj.iplayarr.host}:${appObj.iplayarr.port}${getBasePath()}`;
        }
    }
    return getBaseUrl(event);
}

export function buildNZBDownloadLink(
    baseUrl: string,
    { pid, nzbName, type }: IPlayerSearchResult,
    apiKey: string,
    app?: string
): string {
    return `${baseUrl}/api?mode=nzb-download&pid=${pid}&nzbName=${nzbName}&type=${type}&apikey=${apiKey}${app ? `&app=${app}` : ''}`;
}

/** For a single link. When building many (a search response), resolve the base URL once and use buildNZBDownloadLink. */
export async function createNZBDownloadLink(
    event: H3Event,
    result: IPlayerSearchResult,
    apiKey: string,
    app?: string
): Promise<string> {
    return buildNZBDownloadLink(await getNZBDownloadBaseUrl(event, app), result, apiKey, app);
}

export async function getQualityProfile(): Promise<QualityProfile> {
    const videoQuality = (await configService.getParameter(IplayarrParameter.VIDEO_QUALITY)) as string;
    const profile = qualityProfiles.find(({ id }) => id == videoQuality) as QualityProfile;
    return profile ? profile : (qualityProfiles.find(({ quality }) => quality === 'hd') as QualityProfile);
}

export function removeAllQueryParams(str: string): string {
    const url = new URL(str);
    url.search = '';
    return url.toString();
}

export function splitArrayIntoChunks(arr: any[], chunkSize: number): any[][] {
    const chunks: any[] = [];
    for (let i = 0; i < arr.length; i += chunkSize) {
        chunks.push(arr.slice(i, i + chunkSize));
    }
    return chunks;
}

export function removeLastFourDigitNumber(str: string) {
    return str.replace(/\d{4}(?!.*\d{4})/, '').trim();
}

export function parseEpisodeDetailStrings(
    title: string,
    episode?: string,
    series?: string
): [title: string, episode?: number, series?: number] {
    const episodeNum = parseInt(episode ?? '');
    const seriesMatch = getIplayerSeriesRegex.exec(title);
    const seriesNum = parseInt(seriesMatch ? seriesMatch[1] : (series ?? ''));
    return [
        title.replace(getIplayerSeriesRegex, ''),
        isNaN(episodeNum) ? undefined : episodeNum,
        isNaN(seriesNum) ? undefined : seriesNum,
    ];
}

export function getPotentialRoman(str: string): number {
    return (() => {
        try {
            return deromanize(str);
        } catch {
            return parseInt(str);
        }
    })();
}

export async function calculateSeasonAndEpisode(
    programme: IPlayerProgramMetadata
): Promise<[type: VideoType, episode?: number, episodeTitle?: string, series?: number]> {
    const parent = programme.parent?.programme;

    // Determine series from title or parent position
    const nativeSeriesMatch = parent?.title?.match(nativeSeriesRegex);
    const estimatedSeries = nativeSeriesMatch
        ? getPotentialRoman(nativeSeriesMatch[1])
        : parent?.type == 'series'
          ? (parent.position ?? 0)
          : parent
            ? 0
            : undefined;

    // Check if this is a special episode
    const isSpecial =
        programme.position == null ||
        (parent?.expected_child_count != null && programme.position > parent.expected_child_count);

    // Override series to 0 if counts indicate specials container
    let series =
        parent?.expected_child_count != null &&
        (parent.aggregated_episode_count ?? 0) > parent.expected_child_count &&
        isSpecial
            ? 0
            : estimatedSeries;

    // Determine episode number
    const episodeMatch = programme.title?.match(episodeRegex);
    let episode = episodeMatch
        ? parseInt(episodeMatch[1])
        : !isSpecial && (estimatedSeries ?? 0) > 0
          ? (programme.position ?? 0)
          : parent
            ? 0
            : undefined;

    // Determine episode title - use subtitle for specials in container series
    const episodeTitle =
        episode != null
            ? isSpecial && parent?.position == null
                ? programme.display_title?.subtitle
                : programme.title
            : undefined;

    // Lookup specials/unresolved episodes via Skyhook
    if ((isSpecial || series === 0) && episode === 0 && episodeTitle) {
        const seriesTitle = programme.display_title?.title ?? programme.title;
        const skyhookResult = await SkyhookService.lookupSeriesDetails(seriesTitle, episodeTitle);
        if (skyhookResult) {
            series = skyhookResult.series ?? series;
            episode = skyhookResult.episode ?? episode;
        }
    }

    const type = series != null && episode != null ? VideoType.TV : VideoType.MOVIE;
    return [type, episode, episodeTitle, series];
}

export function convertToMB(size: string): number {
    const regex = /(\d+(\.\d+)?)\s*(KB|MB|GB|GiB|KiB|MiB)/i;
    const match = size.match(regex);

    if (!match) {
        return 0;
    }

    const value = parseFloat(match[1]);
    const unit = match[3].toUpperCase();

    switch (unit) {
        case 'MB':
            return Number(value.toFixed(2)); // Already in MB
        case 'GB':
            return Number((value * 1024).toFixed(2)); // 1 GB = 1024 MB
        case 'GIB':
            return Number((value * 1024).toFixed(2)); // 1 GiB = 1024 MB
        case 'KB':
            return Number((value / 1024).toFixed(2)); // 1 KB = 1/1024 MB
        case 'KIB':
            return Number((value / 1024).toFixed(2)); // 1 KiB = 1/1024 MB
        case 'MIB':
            return Number(value.toFixed(2)); // Already in MB (since MiB and MB are equivalent for practical purposes)
        default:
            return 0;
    }
}

export function getETA(eta: string | undefined, size: number, speed: number, percent: number = 0): string {
    if (eta) return eta;
    if (speed <= 0) {
        return '';
    }

    const remainingSize = size * (1 - percent / 100);
    const totalSeconds = remainingSize / speed;
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function sanitizeLunrQuery(term: string): string {
    // Remove Lunr special characters that could cause parsing errors
    return term.replace(/[:+\-*~^]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Method accounts for CIFS filesystems where copyFile fails due to EPERM errors.
// Under the hood copyFileSync uses rename which can fail on some network filesystems.
/**
 * Non-blocking version of copyWithFallback: copies a file without blocking the event loop,
 * falling back to a stream copy on EPERM (e.g. some CIFS mounts), and waits for the copy to finish.
 */
export async function copyWithFallbackAsync(src: string, dst: string): Promise<void> {
    try {
        await fsp.copyFile(src, dst);
        return;
    } catch (err: any) {
        if (err.code !== 'EPERM') throw err;
    }

    try {
        await pipelineAsync(fs.createReadStream(src), fs.createWriteStream(dst));
    } catch (err) {
        await fsp.unlink(dst).catch(() => undefined);
        throw err;
    }
}
