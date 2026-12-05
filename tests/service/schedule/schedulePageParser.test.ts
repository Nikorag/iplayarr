import { parseSchedulePage } from '../../../server/service/schedule/schedulePageParser';

const URL = 'https://www.bbc.co.uk/schedules/p00fzl6p/2026/12/05';

const episode = (pid: string, startDate: string) => ({
    '@type': 'TVEpisode',
    identifier: pid,
    name: `Episode ${pid}`,
    url: `https://www.bbc.co.uk/programmes/${pid}`,
    partOfSeries: { '@type': 'TVSeries', identifier: 'b006v5tb', name: 'Breakfast' },
    publication: { '@type': 'BroadcastEvent', startDate, endDate: startDate },
});

const structuredData = (episodes: object[]) =>
    `<script type="application/ld+json">
        {"@type":"BreadcrumbList","itemListElement":[],"@context":"https://schema.org"}
    </script>
    <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': episodes })}</script>`;

// As the BBC writes it: attributes spread over several lines inside an <h4 class="programme__titles">
const listing = (entries: [pid: string, label: string][]) =>
    entries
        .map(
            ([pid, label]) => `
    <div class="programme__body">
                <h4 class="programme__titles"><a href="https://www.bbc.co.uk/programmes/${pid}"
           class="br-blocklink__link block-link__target"
           aria-label="${label}"
        ><span class="programme__title delta"><span>Title</span></span></a></h4>
    </div>`
        )
        .join('\n');

describe('parseSchedulePage', () => {
    describe('from the embedded schema.org data', () => {
        it('returns the pids of programmes that have started, in order', () => {
            const html = structuredData([
                episode('m0034y44', '2026-12-05T06:00:00+00:00'),
                episode('m0034y45', '2026-12-05T10:00:00+00:00'),
                episode('m0034y46', '2026-12-05T20:00:00+00:00'),
            ]);

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T16:00:00Z'))).toEqual(['m0034y44', 'm0034y45']);
        });

        it('includes a programme at the moment it starts, and not a second before', () => {
            const html = structuredData([episode('m0034y44', '2026-12-05T06:00:00+00:00')]);

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T05:59:59Z'))).toEqual([]);
            expect(parseSchedulePage(html, URL, new Date('2026-12-05T06:00:00Z'))).toEqual(['m0034y44']);
        });

        it('honours the UTC offset the BBC gives in summer', () => {
            // 19:00 BST is 18:00 UTC
            const html = structuredData([episode('m001abcd', '2026-07-01T19:00:00+01:00')]);

            expect(parseSchedulePage(html, URL, new Date('2026-07-01T17:59:00Z'))).toEqual([]);
            expect(parseSchedulePage(html, URL, new Date('2026-07-01T18:00:00Z'))).toEqual(['m001abcd']);
        });

        it('lists a repeated programme once', () => {
            const html = structuredData([
                episode('m0034y44', '2026-12-05T06:00:00+00:00'),
                episode('m0034y44', '2026-12-05T13:00:00+00:00'),
            ]);

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T16:00:00Z'))).toEqual(['m0034y44']);
        });

        it('skips entries without an id or a readable start time', () => {
            const html = structuredData([
                { '@type': 'TVEpisode', identifier: 'nostart1' },
                { '@type': 'TVEpisode', publication: { startDate: '2026-12-05T06:00:00+00:00' } },
                { ...episode('badstart', 'not a date') },
                episode('m0034y44', '2026-12-05T06:00:00+00:00'),
            ]);

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T16:00:00Z'))).toEqual(['m0034y44']);
        });

        it('is used in preference to the visible listing', () => {
            const html =
                structuredData([episode('fromdata', '2026-12-05T06:00:00+00:00')]) +
                listing([['fromhtml', '5 Dec 06:00: Something']]);

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T16:00:00Z'))).toEqual(['fromdata']);
        });

        it('returns nothing for a day with an empty schedule rather than falling back', () => {
            const html = structuredData([]) + '<p>No programmes</p>';

            expect(parseSchedulePage(html, URL, new Date('2026-12-05T16:00:00Z'))).toEqual([]);
        });
    });

    describe('falling back to the visible listing', () => {
        const now = new Date('2026-12-05T16:00:00Z');

        it('is used when there is no schema.org data', () => {
            const html = listing([
                ['m0034y44', '5 Dec 06:00: Breakfast, 05/12/2026'],
                ['m0034y45', '5 Dec 15:59: Something'],
                ['m0034y46', '5 Dec 16:01: Later'],
                ['m0034y47', '6 Dec 01:35: Joins BBC News'],
            ]);

            expect(parseSchedulePage(html, URL, now)).toEqual(['m0034y44', 'm0034y45']);
        });

        it('is used when the schema.org data is not valid JSON', () => {
            const html =
                '<script type="application/ld+json">{ this is not json </script>' +
                listing([['m0034y44', '5 Dec 06:00: Breakfast']]);

            expect(parseSchedulePage(html, URL, now)).toEqual(['m0034y44']);
        });

        it('reads the time as UK time, whatever timezone the server is in', () => {
            // 19:00 on a summer evening in the UK is 18:00 UTC
            const html = listing([['m001abcd', '1 Jul 19:00: Summer show']]);
            const url = 'https://www.bbc.co.uk/schedules/p00fzl6p/2026/07/01';

            expect(parseSchedulePage(html, url, new Date('2026-07-01T17:59:00Z'))).toEqual([]);
            expect(parseSchedulePage(html, url, new Date('2026-07-01T18:00:00Z'))).toEqual(['m001abcd']);
        });

        it('takes the year from the page\'s address, so late December is not mistaken for next December', () => {
            const html = listing([['m001abcd', '31 Dec 23:00: Hootenanny']]);
            const url = 'https://www.bbc.co.uk/schedules/p00fzl6p/2026/12/31';

            // Read on New Year's Day: with the current year assumed it would be 31 Dec 2027, in the future
            expect(parseSchedulePage(html, url, new Date('2027-01-01T09:00:00Z'))).toEqual(['m001abcd']);
        });

        it('accepts relative links and ignores query strings', () => {
            const html =
                '<div class="programme__titles"><a href="/programmes/abc123?foo=bar" aria-label="5 Dec 07:00: Show"></a></div>';

            expect(parseSchedulePage(html, URL, now)).toEqual(['abc123']);
        });

        it('skips links without a label, a time or an address', () => {
            const html =
                '<h4 class="programme__titles"><a href="/programmes/nolabel1"></a></h4>' +
                '<h4 class="programme__titles"><a href="/programmes/notime12" aria-label="A show with no time"></a></h4>' +
                '<h4 class="programme__titles"><a aria-label="5 Dec 07:00: No link"></a></h4>' +
                '<h4 class="other"><a href="/programmes/wrongcls" aria-label="5 Dec 07:00: Elsewhere"></a></h4>';

            expect(parseSchedulePage(html, URL, now)).toEqual([]);
        });
    });

    it('returns nothing for a page with no schedule in it', () => {
        expect(parseSchedulePage('<html><body>Service unavailable</body></html>', URL)).toEqual([]);
        expect(parseSchedulePage('', URL)).toEqual([]);
    });
});
