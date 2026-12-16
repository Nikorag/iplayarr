import { spawn } from 'child_process';
import Handlebars from 'handlebars';
import cron from 'node-cron';

import nzbFacade from '../facade/nzbFacade';
import { FilenameTemplateContext } from '../types/FilenameTemplateContext';
import { Validator } from './Validator';

const cronRegex: RegExp =
    /^(\*|([0-5]?[0-9])) (\*|([01]?[0-9]|2[0-3])) (\*|([01]?[1-9]|[12][0-9]|3[01])) (\*|([1-9]|1[0-2])) (\*|([0-6]))(\s(\d{4}))?$/;

export class ConfigFormValidator extends Validator {
    async validate(input: any): Promise<{ [key: string]: string }> {
        const validatorError: { [key: string]: string } = {};
        if (!this.directoryExists(input.DOWNLOAD_DIR)) {
            validatorError['DOWNLOAD_DIR'] = `Directory ${input.DOWNLOAD_DIR} does not exist`;
        }
        if (!this.directoryExists(input.COMPLETE_DIR)) {
            validatorError['COMPLETE_DIR'] = `Directory ${input.COMPLETE_DIR} does not exist`;
        }
        if (!this.isNumber(input.ACTIVE_LIMIT)) {
            validatorError['ACTIVE_LIMIT'] = 'Download limit must be a number';
        } else if (!Number.isInteger(Number(input.ACTIVE_LIMIT)) || Number(input.ACTIVE_LIMIT) < 1) {
            // 0 would be accepted as "valid" but means nothing is ever allowed to start downloading
            validatorError['ACTIVE_LIMIT'] = 'Download limit must be a positive whole number (at least 1)';
        }

        if (!this.isNumber(input.RSS_FEED_HOURS)) {
            validatorError['RSS_FEED_HOURS'] = 'RSS Feed Hours must be a number';
        } else if (input.RSS_FEED_HOURS < 0) {
            validatorError['RSS_FEED_HOURS'] = 'RSS Feed Hours must be a positive number';
        }

        if (!input.AUTH_USERNAME) {
            validatorError['AUTH_USERNAME'] = 'Please provide a Username';
        }
        if (!input.AUTH_PASSWORD) {
            validatorError['AUTH_PASSWORD'] = 'Please provide a Password';
        }
        if (!this.matchesRegex(input.REFRESH_SCHEDULE, cronRegex)) {
            validatorError['REFRESH_SCHEDULE'] = 'Please provide a valid cron expression';
        }
        if (!this.compilesSuccessfully(input.TV_FILENAME_TEMPLATE)) {
            validatorError['TV_FILENAME_TEMPLATE'] = 'Template does not compile';
        }
        if (!this.compilesSuccessfully(input.MOVIE_FILENAME_TEMPLATE)) {
            validatorError['MOVIE_FILENAME_TEMPLATE'] = 'Template does not compile';
        }
        if (input.NZB_URL || input.NZB_API_KEY || input.NZB_TYPE || input.NZB_USERNAME || input.NZB_PASSWORD) {
            const response: string | boolean = await nzbFacade.testConnection(
                input.NZB_TYPE,
                input.NZB_URL,
                input.NZB_API_KEY,
                input.NZB_USERNAME,
                input.NZB_PASSWORD
            );
            if (response != true) {
                validatorError['NZB_URL'] = response as string;
                validatorError['NZB_API_KEY'] = response as string;
                validatorError['NZB_USERNAME'] = response as string;
                validatorError['NZB_PASSWORD'] = response as string;
            }
        }
        if (input.LIVE_TV_MODE && !['redirect', 'proxy'].includes(input.LIVE_TV_MODE)) {
            validatorError['LIVE_TV_MODE'] = 'Live TV mode must be redirect or proxy';
        }
        // The VOD settings are hidden while the feature is off, so they cannot block saving
        if (input.VOD_ENABLED === 'true') {
            Object.assign(validatorError, await this.validateVod(input));
        }
        if (input.AUTH_TYPE === 'oidc') {
            if (!input.OIDC_CONFIG_URL) {
                validatorError['OIDC_CONFIG_URL'] = 'Please provide a valid OIDC configuration URL';
            }
            if (!input.OIDC_CLIENT_ID) {
                validatorError['OIDC_CLIENT_ID'] = 'Please provide a valid OIDC client ID';
            }
            if (!input.OIDC_CLIENT_SECRET) {
                validatorError['OIDC_CLIENT_SECRET'] = 'Please provide a valid OIDC client secret';
            }
            if (!input.OIDC_CALLBACK_HOST) {
                validatorError['OIDC_CALLBACK_HOST'] = 'Please provide a valid OIDC callback host';
            }
            if (!input.OIDC_ALLOWED_EMAILS || input.OIDC_ALLOWED_EMAILS.length === 0) {
                validatorError['OIDC_ALLOWED_EMAILS'] = 'Please provide at least one allowed email';
            }
        }
        return validatorError;
    }

    async validateVod(input: any): Promise<{ [key: string]: string }> {
        const errors: { [key: string]: string } = {};
        const present = (value: unknown) => value !== undefined && value !== null && value !== '';
        const integerBetween = (value: unknown, min: number, max: number) =>
            Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;

        if (present(input.VOD_DOWNLOAD_MODE) && !['ffmpeg', 'strm'].includes(input.VOD_DOWNLOAD_MODE)) {
            errors['VOD_DOWNLOAD_MODE'] = 'Download mode must be FFmpeg or STRM';
        }
        if (present(input.VOD_DEFAULT_QUALITY) && !['2160p', '1080p', '720p', '480p'].includes(input.VOD_DEFAULT_QUALITY)) {
            errors['VOD_DEFAULT_QUALITY'] = 'Default quality must be 2160p, 1080p, 720p or 480p';
        }
        if (present(input.VOD_STRM_URL) && !['direct', 'managed'].includes(input.VOD_STRM_URL)) {
            errors['VOD_STRM_URL'] = 'STRM links must be direct or managed';
        }
        if (present(input.VOD_PLAYBACK_BASE_URL)) {
            try {
                const url = new URL(input.VOD_PLAYBACK_BASE_URL);
                if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
            } catch {
                errors['VOD_PLAYBACK_BASE_URL'] = 'Please provide a valid http(s) address, for example http://192.168.1.10:4404';
            }
        } else if (input.VOD_STRM_URL === 'managed' && input.VOD_DOWNLOAD_MODE === 'strm') {
            errors['VOD_PLAYBACK_BASE_URL'] = 'Managed STRM links need the address that your media player can reach iPlayarr on';
        }
        if (present(input.VOD_SYNC_SCHEDULE) && !cron.validate(String(input.VOD_SYNC_SCHEDULE))) {
            errors['VOD_SYNC_SCHEDULE'] = 'Please provide a valid cron expression';
        }
        if (present(input.VOD_SYNC_CONCURRENCY) && !integerBetween(input.VOD_SYNC_CONCURRENCY, 1, 8)) {
            errors['VOD_SYNC_CONCURRENCY'] = 'Concurrent syncs must be a whole number from 1 to 8';
        }
        if (present(input.VOD_MAX_ITEMS_PER_SOURCE) && !integerBetween(input.VOD_MAX_ITEMS_PER_SOURCE, 1000, 2000000)) {
            errors['VOD_MAX_ITEMS_PER_SOURCE'] = 'Item limit must be a whole number from 1,000 to 2,000,000';
        }
        if (present(input.FFMPEG_EXEC)) {
            // A single executable path, never a command line
            if (/[\r\n\0]/.test(input.FFMPEG_EXEC)) {
                errors['FFMPEG_EXEC'] = 'Please provide just the path to the ffmpeg executable';
            } else if (input.VOD_DOWNLOAD_MODE !== 'strm' && !(await this.ffmpegRuns(input.FFMPEG_EXEC))) {
                errors['FFMPEG_EXEC'] = `Could not run '${input.FFMPEG_EXEC}'. Check that ffmpeg is installed and the path is right`;
            }
        }
        return errors;
    }

    ffmpegRuns(executable: string): Promise<boolean> {
        return new Promise((resolve) => {
            try {
                const child = spawn(executable, ['-version'], { stdio: 'ignore' });
                const timer = setTimeout(() => {
                    child.kill('SIGKILL');
                    resolve(false);
                }, 5000);
                child.on('error', () => {
                    clearTimeout(timer);
                    resolve(false);
                });
                child.on('close', (code) => {
                    clearTimeout(timer);
                    resolve(code === 0);
                });
            } catch {
                resolve(false);
            }
        });
    }

    compilesSuccessfully(template: string): boolean {
        try {
            const hbTemplate = Handlebars.compile(template, { strict: true });
            const dummyContext: FilenameTemplateContext = {
                title: 'title',
                season: '01',
                episode: '01',
                quality: '720p',
            };
            hbTemplate(dummyContext);
            return true;
        } catch {
            return false;
        }
    }
}
