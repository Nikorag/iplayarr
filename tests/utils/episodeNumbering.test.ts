import { Synonym } from '../../server/types/Synonym';
import {
    cleanNumberingRules,
    formatPinnedEpisodes,
    formatSeasonRules,
    parsePinnedEpisodes,
    parseSeasonRules,
    sonarrNumbering,
    synonymForClient,
    synonymFromRequest,
} from '../../server/utils/episodeNumbering';

const synonym = (extra: Partial<Synonym> = {}): Synonym => ({ id: '1', from: 'Show', target: 'Show', exemptions: '', ...extra });

describe('sonarrNumbering', () => {
    it('uses iPlayer numbering when there is nothing to change it', () => {
        expect(sonarrNumbering({ pid: 'a', series: 2, episode: 3 })).toEqual({ season: 2, episode: 3 });
        expect(sonarrNumbering({ pid: 'a' }, synonym())).toEqual({ season: undefined, episode: undefined });
    });

    it('applies the season offset as before', () => {
        expect(sonarrNumbering({ pid: 'a', series: 52, episode: 3 }, synonym({ seasonOffset: -49 }))).toEqual({ season: 3, episode: 3 });
    });

    it('shifts the episode number as well for a series with a rule, and leaves other series alone', () => {
        const s = synonym({ seasonOffset: 1, seasonRules: [{ series: 2, season: 2, episodeOffset: 13 }] });
        expect(sonarrNumbering({ pid: 'a', series: 2, episode: 1 }, s)).toEqual({ season: 2, episode: 14 });
        expect(sonarrNumbering({ pid: 'b', series: 3, episode: 1 }, s)).toEqual({ season: 4, episode: 1 });
    });

    it('lets a pinned programme win over a rule, and number one that iPlayer leaves unnumbered', () => {
        const s = synonym({ seasonRules: [{ series: 2, season: 2, episodeOffset: 13 }], pinnedEpisodes: [{ pid: 'm002d3lr', season: 0, episode: 1 }] });
        expect(sonarrNumbering({ pid: 'm002d3lr', series: 2, episode: 5 }, s)).toEqual({ season: 0, episode: 1 });
        expect(sonarrNumbering({ pid: 'm002d3lr' }, s)).toEqual({ season: 0, episode: 1 });
        expect(sonarrNumbering({ pid: 'other', series: 2, episode: 5 }, s)).toEqual({ season: 2, episode: 18 });
    });
});

describe('cleanNumberingRules', () => {
    it('keeps good rules, turning numbers in strings into numbers', () => {
        expect(cleanNumberingRules({ seasonRules: [{ series: '2', season: 2, episodeOffset: '13' }], pinnedEpisodes: [{ pid: ' m002d3lr ', season: '1', episode: 5 }] })).toEqual({
            seasonRules: [{ series: 2, season: 2, episodeOffset: 13 }],
            pinnedEpisodes: [{ pid: 'm002d3lr', season: 1, episode: 5 }],
        });
    });

    it('drops empty lists', () => {
        expect(cleanNumberingRules({ seasonRules: [], pinnedEpisodes: [] })).toEqual({});
    });

    it.each([
        [{ seasonRules: 'x' }, /must be a list/],
        [{ seasonRules: [{ series: 'a', season: 1 }] }, /Season rule 1/],
        [{ seasonRules: [{ series: 1, season: 1, episodeOffset: 1.5 }] }, /Season rule 1/],
        [{ seasonRules: [{ series: 1, season: 1 }, { series: 1, season: 2 }] }, /more than one season rule for series 1/],
        [{ pinnedEpisodes: [{ pid: '../x', season: 1, episode: 1 }] }, /programme id/],
        [{ pinnedEpisodes: [{ pid: 'abc', season: 1 }] }, /Pinned episode 1/],
        [{ pinnedEpisodes: [{ pid: 'abc', season: 1, episode: 1 }, { pid: 'abc', season: 1, episode: 2 }] }, /pinned more than once/],
    ])('refuses %j', (input, message) => {
        expect(() => cleanNumberingRules(input)).toThrow(message);
    });
});

describe('rule text', () => {
    it('reads and writes season rules', () => {
        expect(parseSeasonRules('S2 -> S2 +13; s3->S4 -2\nS5 -> S5')).toEqual([
            { series: 2, season: 2, episodeOffset: 13 },
            { series: 3, season: 4, episodeOffset: -2 },
            { series: 5, season: 5, episodeOffset: 0 },
        ]);
        expect(formatSeasonRules([{ series: 2, season: 2, episodeOffset: 13 }, { series: 3, season: 4, episodeOffset: -2 }])).toBe('S2 -> S2 +13; S3 -> S4 -2');
        expect(() => parseSeasonRules('series two')).toThrow(/isn't a season rule/);
    });

    it('reads and writes pinned episodes, accepting a pasted iPlayer address', () => {
        expect(parsePinnedEpisodes('m002d3lr -> S01E05; https://www.bbc.co.uk/iplayer/episode/b00vjgsh/octonauts -> S00E01')).toEqual([
            { pid: 'm002d3lr', season: 1, episode: 5 },
            { pid: 'b00vjgsh', season: 0, episode: 1 },
        ]);
        expect(formatPinnedEpisodes([{ pid: 'm002d3lr', season: 1, episode: 5 }])).toBe('m002d3lr -> S01E05');
        expect(() => parsePinnedEpisodes('m002d3lr')).toThrow(/isn't a pinned episode/);
    });
});

describe('synonyms from and for the web form', () => {
    it('turns the form text into rules, and back', () => {
        const saved = synonymFromRequest({ ...synonym(), seasonRulesText: 'S2 -> S2 +13', pinnedEpisodesText: 'm002d3lr -> S00E01' } as any);
        expect(saved).toEqual({ ...synonym(), seasonRules: [{ series: 2, season: 2, episodeOffset: 13 }], pinnedEpisodes: [{ pid: 'm002d3lr', season: 0, episode: 1 }] });
        expect(synonymForClient(saved)).toMatchObject({ seasonRulesText: 'S2 -> S2 +13', pinnedEpisodesText: 'm002d3lr -> S00E01' });
    });

    it('clears the rules when the text is emptied, and accepts lists from the API', () => {
        expect(synonymFromRequest({ ...synonym({ seasonRules: [{ series: 1, season: 1, episodeOffset: 1 }] }), seasonRulesText: '' } as any)).toEqual(synonym());
        expect(synonymFromRequest(synonym({ pinnedEpisodes: [{ pid: 'abc', season: 1, episode: 1 }] }))).toMatchObject({ pinnedEpisodes: [{ pid: 'abc', season: 1, episode: 1 }] });
    });
});
