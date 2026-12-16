import axios, { Axios } from 'axios';
import https from 'https';
import pLimit from 'p-limit';

import { ChannelDefinition, ChannelSchedule } from '../../constants/ChannelSchedule';
import { IplayarrParameter } from '../../types/IplayarrParameters';
import { IPlayerDetails } from '../../types/IPlayerDetails';
import { IPlayerSearchResult } from '../../types/IPlayerSearchResult';
import { getQualityProfile, splitArrayIntoChunks } from '../../utils/Utils';
import CacheService from '../cache/cacheService';
import configService from '../configService';
import iplayerDetailsService from '../iplayerDetailsService';
import loggingService from '../loggingService';
import NativeSearchService from '../search/NativeSearchService';
import synonymService from '../synonymService';
import { AbstractScheduleService } from './AbstractScheduleService';
import { parseSchedulePage } from './schedulePageParser';

// How long a cached feed is served before a background refresh is started
const STALE_AFTER_MS = 2700 * 1000;
// A failing refresh (BBC rate limiting, outage) must not be retried on every request
const MIN_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
// The last good feed is kept far longer than it is considered fresh, so a run of failed refreshes
// degrades to a stale feed rather than an empty one
const FEED_RETENTION_SECONDS = 24 * 60 * 60;
const SCHEDULE_PAGE_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 30 * 1000;
// Responses that mean "this page does not exist", as opposed to "try again later"
const PERMANENT_STATUSES = [404, 410];
const RETRYABLE_NETWORK_CODES = ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED'];

// Programme details are cached by pid so a refresh only fetches programmes it has not seen before
const DETAILS_RETENTION_SECONDS = 7 * 24 * 60 * 60;

// Progress is logged every this many percent
const PROGRESS_LOG_STEP_PERCENT = 10;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class NativeScheduleService implements AbstractScheduleService {
    scheduleCache: CacheService<IPlayerSearchResult[]> = new CacheService('schedule_cache', FEED_RETENTION_SECONDS);
    cacheTime: CacheService<number> = new CacheService('schedule_cache_time', FEED_RETENTION_SECONDS);
    detailsCache: CacheService<IPlayerDetails> = new CacheService('schedule_details_cache', DETAILS_RETENTION_SECONDS);
    caching: boolean = false;
    lastRefreshFinished: number = 0;
    // Shared keep-alive axios instance for the current refresh (schedule pages and details)
    axiosInstance: Axios = axios;
    lastRefreshAttempt: number = 0;
    // Schedule pages that could not be loaded (after retries) during the current refresh
    failedPages: number = 0;
    // Schedule pages fetched during the current refresh
    pagesFetched: number = 0;
    retryBaseDelayMs: number = 1000;
    // Channels already reported as missing, so the warning is logged once rather than on every refresh
    missingChannelsWarned: Set<string> = new Set();

    // `force: false` (used by the cron schedule) skips the refresh if one finished very recently, so a
    // stale-triggered refresh and the cron tick do not run back to back
    async refreshCache(force: boolean = true): Promise<void> {
        if (this.caching) {
            loggingService.log('A schedule refresh is already running, skipping this one');
            return;
        }
        if (!force && Date.now() - this.lastRefreshFinished < MIN_REFRESH_INTERVAL_MS) {
            loggingService.log('A schedule refresh finished recently, skipping this one');
            return;
        }
        this.caching = true;
        this.lastRefreshAttempt = Date.now();
        try {
            await this.#refresh();
        } finally {
            this.lastRefreshFinished = Date.now();
            this.axiosInstance = axios;
            this.caching = false;
        }
    }

    async #refresh(): Promise<void> {
        this.failedPages = 0;
        this.pagesFetched = 0;
        // Create a single axios instance with keep-alive agent, shared by schedule pages and details
        const axiosInstance = axios.create({ httpsAgent: new https.Agent({ keepAlive: true }) });
        this.axiosInstance = axiosInstance;
        const { sizeFactor } = await getQualityProfile();

        const rssHours: string = (await configService.getParameter(IplayarrParameter.RSS_FEED_HOURS)) as string;
        const scheduleLimit = pLimit(5);
        const dupedPids = await Promise.all(ChannelSchedule.map(channel => scheduleLimit(() => this.getChannelPids(channel, rssHours))));
        const pids = [...new Set(dupedPids.flat())];

        loggingService.log(`Fetched ${this.pagesFetched} schedule pages (${this.failedPages} failed), found ${pids.length} programmes.`);

        const chunkInfos: IPlayerDetails[] = [];
        const uncachedPids: string[] = [];
        for (const pid of pids) {
            const cached = await this.detailsCache.get(pid);
            if (cached) {
                chunkInfos.push(cached);
            } else {
                uncachedPids.push(pid);
            }
        }
        const cachedCount = chunkInfos.length;

        const chunks = splitArrayIntoChunks(uncachedPids, 5);
        let completed = 0;
        let lastLoggedPercent = 0;

        const chunkLimit = pLimit(10);
        await Promise.all(
            chunks.map(chunk => chunkLimit(async () => {
                try {
                    const results = await iplayerDetailsService.details(chunk, axiosInstance);
                    chunkInfos.push(...results);
                    await Promise.all(results.map((info) => this.detailsCache.set(info.pid, info)));
                } catch (error) {
                    loggingService.error(`Error fetching details for chunk ${chunk}: ${error}`);
                }

                completed++;
                const percent = Math.round((completed / chunks.length) * 100);
                if (percent - lastLoggedPercent >= PROGRESS_LOG_STEP_PERCENT || completed === chunks.length) {
                    lastLoggedPercent = percent;
                    loggingService.log(`Progress: ${percent}% (${completed}/${chunks.length})`);
                }
            }))
        );

        loggingService.log(`Fetched details for ${chunkInfos.length} programmes (${cachedCount} from cache).`);

        const results: IPlayerSearchResult[] = await Promise.all(
            chunkInfos.map(async (info: IPlayerDetails) => {
                const synonym = await synonymService.getSynonym(info.title);
                return NativeSearchService.createSearchResult(info.title, info, sizeFactor, synonym);
            })
        );

        const previous = await this.scheduleCache.get('schedule');
        // Pages the BBC refused to serve leave gaps, so fill them from the previous feed rather than
        // replacing a good feed with a partial one
        const feed = this.failedPages > 0 ? this.#mergeWithPrevious(results, previous, rssHours) : results;

        if (feed.length === 0 && previous?.length) {
            loggingService.error(
                `Schedule refresh found no programmes (${this.failedPages} pages failed), keeping the previous feed`
            );
            this.cacheTime.set('last_cached', this.#retrySoonTimestamp());
            return;
        }

        await this.scheduleCache.set('schedule', feed);
        if (this.failedPages > 0) {
            loggingService.error(
                `${this.failedPages} schedule pages could not be loaded, the feed is incomplete and will be refreshed again shortly`
            );
            await this.cacheTime.set('last_cached', this.#retrySoonTimestamp());
        } else {
            await this.cacheTime.set('last_cached', Date.now());
        }
    }

    // A "last cached" time that makes the feed count as stale again after MIN_REFRESH_INTERVAL_MS
    #retrySoonTimestamp(): number {
        return Date.now() - (STALE_AFTER_MS - MIN_REFRESH_INTERVAL_MS);
    }

    // New results win, previous ones are kept (unless older than the RSS window) for anything a failed page hid
    #mergeWithPrevious(
        results: IPlayerSearchResult[],
        previous: IPlayerSearchResult[] | undefined,
        rssHours: string
    ): IPlayerSearchResult[] {
        const cutoff = Date.now() - parseInt(rssHours) * 60 * 60 * 1000;
        const merged = new Map<string, IPlayerSearchResult>();
        for (const result of previous ?? []) {
            const pubDate = result.pubDate ? new Date(result.pubDate as unknown as string).getTime() : undefined;
            if (pubDate === undefined || isNaN(pubDate) || pubDate >= cutoff) {
                merged.set(result.pid, result);
            }
        }
        for (const result of results) {
            merged.set(result.pid, result);
        }
        return [...merged.values()];
    }

    async getFeed(): Promise<IPlayerSearchResult[]> {
        const lastCachedEpoch = await this.cacheTime.get('last_cached');

        const stale = !lastCachedEpoch || lastCachedEpoch + STALE_AFTER_MS < Date.now();
        if (stale && !this.caching && Date.now() - this.lastRefreshAttempt >= MIN_REFRESH_INTERVAL_MS) {
            // Serve what we have now and refresh in the background. A failure here must be reported, not
            // left as an unhandled rejection (which takes the whole process down).
            this.refreshCache().catch((error) => {
                loggingService.error(`Schedule refresh failed: ${error?.message ?? error}`);
            });
        }

        const results = await this.scheduleCache.get('schedule');
        if (!results) {
            loggingService.error('No results found in schedule cache');
            return [];
        }

        results.forEach((result) => {
            result.pubDate = result.pubDate ? new Date(result.pubDate as unknown as string) : undefined;
        });

        return results;
    }

    async getChannelPids({ id }: ChannelDefinition, rssHours: string): Promise<string[]> {
        const hours = parseInt(rssHours);
        const days = Math.ceil(hours / 24);

        const date = new Date();
        date.setDate(date.getDate() - days - 1);

        const allPids: Set<string> = new Set();

        while (date.toDateString() !== new Date().toDateString()) {
            date.setDate(date.getDate() + 1);

            const year = date.getFullYear();
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const day = String(date.getDate()).padStart(2, '0');

            const url = `https://www.bbc.co.uk/schedules/${id}/${year}/${month}/${day}`;

            const pids = await this.getPidsFromSchedulePage(url);
            pids.forEach(pid => allPids.add(pid));
        }

        return Array.from(allPids);
    }

    async getPidsFromSchedulePage(url: string): Promise<string[]> {
        try {
            const data = await this.#fetchWithRetry(url);
            this.pagesFetched++;
            return parseSchedulePage(data, url);
        } catch (error: any) {
            if (PERMANENT_STATUSES.includes(error?.response?.status)) {
                // The page isn't there (a channel the BBC has dropped, a day it has no schedule for). Asking
                // again won't change that, so it is not a reason to call the feed incomplete and retry early.
                this.#warnMissingOnce(url, error.response.status);
                return [];
            }
            this.failedPages++;
            loggingService.error(`Error fetching schedule page: ${url} — ${error}`);
            return [];
        }
    }

    #warnMissingOnce(url: string, status: number): void {
        const channel = url.split('/schedules/')[1]?.split('/')[0] ?? url;
        if (!this.missingChannelsWarned.has(channel)) {
            this.missingChannelsWarned.add(channel);
            loggingService.log(
                `Schedule page ${url} returned HTTP ${status}; skipping it. If this channel has gone for good it should be removed from ChannelSchedule.`
            );
        }
    }

    // The BBC rate limits (429) when many schedule pages are requested together, and it sometimes has a bad
    // moment (5xx, dropped connection), so retry those with a delay instead of silently losing the page.
    async #fetchWithRetry(url: string): Promise<string> {
        for (let attempt = 1; ; attempt++) {
            try {
                return (await this.axiosInstance.get(url)).data;
            } catch (error) {
                if (attempt >= SCHEDULE_PAGE_ATTEMPTS || !this.#isRetryable(error)) {
                    throw error;
                }
                const delay = this.#retryDelayMs(error, attempt);
                loggingService.log(
                    `Schedule page ${url} failed (${this.#describe(error)}), retrying in ${Math.round(delay / 1000)}s (attempt ${attempt}/${SCHEDULE_PAGE_ATTEMPTS})`
                );
                await sleep(delay);
            }
        }
    }

    #isRetryable(error: any): boolean {
        const status = error?.response?.status;
        if (status !== undefined) {
            return status === 429 || status >= 500;
        }
        // No response at all: only retry genuine network failures, not programming errors
        return RETRYABLE_NETWORK_CODES.includes(error?.code);
    }

    #retryDelayMs(error: any, attempt: number): number {
        const retryAfter = error?.response?.headers?.['retry-after'];
        if (retryAfter !== undefined) {
            const seconds = Number(retryAfter);
            const ms = !isNaN(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
            if (!isNaN(ms) && ms >= 0) {
                return Math.min(ms, MAX_RETRY_DELAY_MS);
            }
        }
        return Math.min(this.retryBaseDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
    }

    #describe(error: any): string {
        return error?.response?.status ? `HTTP ${error.response.status}` : (error?.code ?? error?.message ?? 'unknown error');
    }
}

export default new NativeScheduleService();
