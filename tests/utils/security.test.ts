import path from 'path';

import {
    isInsideDirectory,
    isValidPid,
    safeEqual,
    sanitiseFileName,
    stripLeadingDashes,
} from '../../server/utils/security';

describe('security utils', () => {
    describe('safeEqual', () => {
        it('matches identical strings only', () => {
            expect(safeEqual('abc', 'abc')).toBe(true);
            expect(safeEqual('abc', 'abd')).toBe(false);
            expect(safeEqual('abc', 'abcd')).toBe(false);
        });

        it.each([
            [undefined, 'abc'],
            ['abc', undefined],
            [undefined, undefined],
            [null, null],
            [['abc'] as any, 'abc'],
        ])('never matches a missing or non-string value (%p, %p)', (a, b) => {
            expect(safeEqual(a, b)).toBe(false);
        });
    });

    describe('isValidPid', () => {
        it.each(['b00vjgsh', 'm001kscd', 'p0fq3s31', 'B00VJGSH'])('accepts %s', (pid) => {
            expect(isValidPid(pid)).toBe(true);
        });

        it.each(['', '..', '../etc', 'a/b', 'a\\b', '-pid', 'a b', 'a;b', 'a$(id)', 'a.b', undefined, 42, ['b00vjgsh']])(
            'rejects %p',
            (pid) => {
                expect(isValidPid(pid)).toBe(false);
            }
        );
    });

    describe('sanitiseFileName', () => {
        it('leaves an ordinary release name alone', () => {
            expect(sanitiseFileName('Octonauts.S01E12.The.Monster.Map.WEBDL.720p-BBC')).toBe(
                'Octonauts.S01E12.The.Monster.Map.WEBDL.720p-BBC'
            );
        });

        it.each(['../../etc/passwd', '..\\..\\windows', '/absolute/path', 'a/../../b', '....//....//x'])(
            'keeps %p inside the directory it is written to',
            (name) => {
                const clean = sanitiseFileName(name);
                expect(clean).not.toMatch(/[\\/]/);
                expect(clean).not.toContain('..');
                expect(isInsideDirectory('/complete', path.join('/complete', `${clean}.mp4`))).toBe(true);
            }
        );

        it('falls back to a name when nothing usable is left', () => {
            expect(sanitiseFileName('../..')).toBe('Unknown');
            expect(sanitiseFileName(undefined)).toBe('Unknown');
        });
    });

    describe('isInsideDirectory', () => {
        it('accepts the directory and anything beneath it', () => {
            expect(isInsideDirectory('/data', '/data')).toBe(true);
            expect(isInsideDirectory('/data', '/data/a/b.mp4')).toBe(true);
        });

        it('rejects siblings, parents and lookalikes', () => {
            expect(isInsideDirectory('/data', '/data/../etc')).toBe(false);
            expect(isInsideDirectory('/data', '/')).toBe(false);
            expect(isInsideDirectory('/data', '/database/file')).toBe(false);
        });
    });

    describe('stripLeadingDashes', () => {
        it('stops a value being read as a command line option', () => {
            expect(stripLeadingDashes('--pid-recursive')).toBe('pid-recursive');
            expect(stripLeadingDashes('Doctor Who - Specials')).toBe('Doctor Who - Specials');
        });
    });
});
