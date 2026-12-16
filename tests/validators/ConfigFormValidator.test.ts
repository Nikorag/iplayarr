import nzbFacade from '../../server/facade/nzbFacade';
import { ConfigFormValidator } from '../../server/validators/ConfigFormValidator';

// Mock nzbFacade
jest.mock('../../server/facade/nzbFacade', () => ({
    testConnection: jest.fn(),
}));

describe('ConfigFormValidator', () => {
    let validator: ConfigFormValidator;

    beforeEach(() => {
        validator = new ConfigFormValidator();

        // Stub directoryExists and isNumber
        validator.directoryExists = jest.fn((dir) => dir === '/valid/path');
        validator.isNumber = jest.fn((val) => !isNaN(Number(val)));
    });

    it('should return no errors for valid input', async () => {
        (nzbFacade.testConnection as jest.Mock).mockResolvedValue(true);

        const validInput = {
            DOWNLOAD_DIR: '/valid/path',
            COMPLETE_DIR: '/valid/path',
            ACTIVE_LIMIT: 5,
            RSS_FEED_HOURS: 3,
            AUTH_USERNAME: 'user',
            AUTH_PASSWORD: 'pass',
            REFRESH_SCHEDULE: '0 0 * * *',
            TV_FILENAME_TEMPLATE: '{{title}}.S{{season}}E{{episode}}.{{quality}}',
            MOVIE_FILENAME_TEMPLATE: '{{title}}.{{quality}}',
            NZB_TYPE: 'nzbget',
            NZB_URL: 'http://example.com',
            NZB_API_KEY: 'apikey',
            NZB_USERNAME: 'nzbuser',
            NZB_PASSWORD: 'nzbpass',
        };

        const result = await validator.validate(validInput);
        expect(result).toEqual({});
    });

    it('should validate missing directories', async () => {
        validator.directoryExists = jest.fn(() => false);
        const result = await validator.validate({ DOWNLOAD_DIR: '/bad', COMPLETE_DIR: '/bad' });
        expect(result.DOWNLOAD_DIR).toMatch(/does not exist/);
        expect(result.COMPLETE_DIR).toMatch(/does not exist/);
    });

    it('should validate number fields', async () => {
        const input = {
            DOWNLOAD_DIR: '/valid/path',
            COMPLETE_DIR: '/valid/path',
            ACTIVE_LIMIT: -1,
            RSS_FEED_HOURS: 'abc',
        };

        const result = await validator.validate(input);
        expect(result.ACTIVE_LIMIT).toMatch(/at least 1/);
        expect(result.RSS_FEED_HOURS).toMatch(/must be a number/);
    });

    it.each([[0], ['0'], [-1], [1.5], ['2.5']])('rejects a download limit of %p', async (limit) => {
        const result = await validator.validate({
            DOWNLOAD_DIR: '/valid/path',
            COMPLETE_DIR: '/valid/path',
            ACTIVE_LIMIT: limit,
            RSS_FEED_HOURS: 1,
        });
        expect(result.ACTIVE_LIMIT).toMatch(/at least 1/);
    });

    it.each([[1], ['1'], [5], ['3']])('accepts a download limit of %p', async (limit) => {
        const result = await validator.validate({
            DOWNLOAD_DIR: '/valid/path',
            COMPLETE_DIR: '/valid/path',
            ACTIVE_LIMIT: limit,
            RSS_FEED_HOURS: 1,
        });
        expect(result.ACTIVE_LIMIT).toBeUndefined();
    });

    it('should validate missing auth', async () => {
        const result = await validator.validate({});
        expect(result.AUTH_USERNAME).toMatch(/provide a Username/);
        expect(result.AUTH_PASSWORD).toMatch(/provide a Password/);
    });

    it('should validate invalid cron expression', async () => {
        const input = {
            REFRESH_SCHEDULE: 'invalid cron',
        };
        const result = await validator.validate(input);
        expect(result.REFRESH_SCHEDULE).toMatch(/valid cron expression/);
    });

    it('should accept the supported Live TV modes and reject others', async () => {
        expect((await validator.validate({ LIVE_TV_MODE: 'redirect' })).LIVE_TV_MODE).toBeUndefined();
        expect((await validator.validate({ LIVE_TV_MODE: 'proxy' })).LIVE_TV_MODE).toBeUndefined();
        expect((await validator.validate({ LIVE_TV_MODE: 'tunnel' })).LIVE_TV_MODE).toMatch(/redirect or proxy/);
    });

    it('should catch invalid Handlebars template', async () => {
        const input = {
            TV_FILENAME_TEMPLATE: '{{invalid',
            MOVIE_FILENAME_TEMPLATE: '{{title}} {{#if}}',
        };
        const result = await validator.validate(input);
        expect(result.TV_FILENAME_TEMPLATE).toMatch(/does not compile/);
        expect(result.MOVIE_FILENAME_TEMPLATE).toMatch(/does not compile/);
    });

    it('should return errors from NZB connection test', async () => {
        (nzbFacade.testConnection as jest.Mock).mockResolvedValue('Connection failed');

        const input = {
            DOWNLOAD_DIR: '/valid/path',
            COMPLETE_DIR: '/valid/path',
            ACTIVE_LIMIT: 1,
            RSS_FEED_HOURS: 1,
            AUTH_USERNAME: 'user',
            AUTH_PASSWORD: 'pass',
            REFRESH_SCHEDULE: '0 0 * * *',
            TV_FILENAME_TEMPLATE: '{{title}}.S{{season}}E{{episode}}.{{quality}}',
            MOVIE_FILENAME_TEMPLATE: '{{title}}.{{quality}}',
            NZB_TYPE: 'nzbget',
            NZB_URL: 'http://bad.url',
            NZB_API_KEY: 'badkey',
            NZB_USERNAME: 'baduser',
            NZB_PASSWORD: 'badpass',
        };

        const result = await validator.validate(input);
        expect(result.NZB_URL).toBe('Connection failed');
        expect(result.NZB_API_KEY).toBe('Connection failed');
        expect(result.NZB_USERNAME).toBe('Connection failed');
        expect(result.NZB_PASSWORD).toBe('Connection failed');
    });
});

describe('ConfigFormValidator VOD settings', () => {
    const validator = new ConfigFormValidator();
    beforeEach(() => {
        validator.ffmpegRuns = jest.fn().mockResolvedValue(true);
    });

    it('accepts the defaults and ignores settings that are not sent', async () => {
        expect(await validator.validateVod({})).toEqual({});
        expect(
            await validator.validateVod({
                VOD_DOWNLOAD_MODE: 'ffmpeg',
                VOD_STRM_URL: 'direct',
                FFMPEG_EXEC: 'ffmpeg',
                VOD_SYNC_SCHEDULE: '0 */6 * * *',
                VOD_SYNC_CONCURRENCY: '2',
                VOD_MAX_ITEMS_PER_SOURCE: '250000',
            })
        ).toEqual({});
    });

    it('rejects bad modes, schedules and limits', async () => {
        const errors = await validator.validateVod({
            VOD_DOWNLOAD_MODE: 'curl',
            VOD_STRM_URL: 'proxy',
            VOD_SYNC_SCHEDULE: 'whenever',
            VOD_SYNC_CONCURRENCY: '50',
            VOD_MAX_ITEMS_PER_SOURCE: '5',
            VOD_PLAYBACK_BASE_URL: 'ftp://nope',
        });
        expect(Object.keys(errors).sort()).toEqual(['VOD_DOWNLOAD_MODE', 'VOD_MAX_ITEMS_PER_SOURCE', 'VOD_PLAYBACK_BASE_URL', 'VOD_STRM_URL', 'VOD_SYNC_CONCURRENCY', 'VOD_SYNC_SCHEDULE']);
    });

    it('needs a playback address for managed STRM links', async () => {
        expect((await validator.validateVod({ VOD_DOWNLOAD_MODE: 'strm', VOD_STRM_URL: 'managed' })).VOD_PLAYBACK_BASE_URL).toMatch(/can reach iPlayarr/);
        expect(await validator.validateVod({ VOD_DOWNLOAD_MODE: 'strm', VOD_STRM_URL: 'managed', VOD_PLAYBACK_BASE_URL: 'http://192.168.1.2:4404' })).toEqual({});
    });

    it('checks ffmpeg only in ffmpeg mode, and only as a bare executable path', async () => {
        validator.ffmpegRuns = jest.fn().mockResolvedValue(false);
        expect((await validator.validateVod({ FFMPEG_EXEC: '/nope/ffmpeg' })).FFMPEG_EXEC).toMatch(/Could not run/);
        expect(await validator.validateVod({ FFMPEG_EXEC: '/nope/ffmpeg', VOD_DOWNLOAD_MODE: 'strm' })).toEqual({});
        expect((await validator.validateVod({ FFMPEG_EXEC: 'ffmpeg\n-i x' })).FFMPEG_EXEC).toMatch(/just the path/);
    });

    it('really runs ffmpeg -version, and reports one that is missing', async () => {
        const real = new ConfigFormValidator();
        expect(await real.ffmpegRuns('/definitely/not/here')).toBe(false);
    });
});

describe('ConfigFormValidator VOD feature flag', () => {
    it('only checks the hidden VOD settings once the feature is enabled', async () => {
        const validator = new ConfigFormValidator();
        validator.ffmpegRuns = jest.fn().mockResolvedValue(true);
        const spy = jest.spyOn(validator, 'validateVod');
        await validator.validate({ VOD_ENABLED: 'false', VOD_DOWNLOAD_MODE: 'curl' });
        expect(spy).not.toHaveBeenCalled();
        await validator.validate({ VOD_ENABLED: 'true', VOD_DOWNLOAD_MODE: 'curl' });
        expect(spy).toHaveBeenCalledTimes(1);
    });
});
