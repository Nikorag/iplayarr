/**
 * Pulls the programme ids that have already been broadcast out of a BBC schedule page
 * (https://www.bbc.co.uk/schedules/<service>/<yyyy>/<mm>/<dd>).
 *
 * The page carries its listing twice. The one read here by preference is the schema.org data the BBC embeds
 * for search engines: a JSON document with one TVEpisode per broadcast, each with the programme id and an
 * exact start time. Reading it is a JSON.parse rather than building a browser-style document for a 250KB
 * page, and the times come with a UTC offset, so nothing depends on the server's timezone or on guessing the year.
 *
 * If that data is missing or unreadable the visible listing is used instead, by scanning for its links.
 */

const JSON_LD_BLOCK = /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
const TITLES_BLOCK = /<[a-z0-9]+\b[^>]*\bclass\s*=\s*["'][^"']*\bprogramme__titles\b[^"']*["'][^>]*>\s*<a\b([^>]*)>/gi;
const HREF = /\bhref\s*=\s*["']([^"']*)["']/i;
const ARIA_LABEL = /\baria-label\s*=\s*["']([^"']*)["']/i;
const URL_DATE = /\/(\d{4})\/\d{2}\/\d{2}(?:[/?#]|$)/;
// "27 Apr 07:00: Title"
const LABEL_TIME = /^\s*(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{1,2}):(\d{2})\b/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const londonClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
});

// The listing shows UK time whatever timezone the server is in, so work out the instant that wall-clock time means
function ukTimeToEpoch(year: number, month: number, day: number, hour: number, minute: number): number {
    const asUtc = Date.UTC(year, month, day, hour, minute);
    const parts = Object.fromEntries(londonClock.formatToParts(asUtc).map(({ type, value }) => [type, Number(value)]));
    const shownInLondon = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return asUtc - (shownInLondon - asUtc);
}

interface Broadcast {
    pid: string;
    start: number;
}

function broadcastsFromStructuredData(html: string): Broadcast[] | undefined {
    let found: Broadcast[] | undefined;
    for (const [, json] of html.matchAll(JSON_LD_BLOCK)) {
        let document: any;
        try {
            document = JSON.parse(json);
        } catch {
            continue;
        }
        const graph: unknown = document?.['@graph'];
        if (!Array.isArray(graph)) {
            continue;
        }
        for (const item of graph) {
            const pid = item?.identifier;
            const start = Date.parse(item?.publication?.startDate);
            if (typeof pid === 'string' && pid && !isNaN(start)) {
                (found ??= []).push({ pid, start });
            }
        }
    }
    return found;
}

// The visible listing labels each programme "27 Apr 07:00: Title", with no year: take it from the page's own date
function broadcastsFromListing(html: string, year: number): Broadcast[] {
    const found: Broadcast[] = [];
    for (const [, attributes] of html.matchAll(TITLES_BLOCK)) {
        const label = ARIA_LABEL.exec(attributes)?.[1];
        const pid = HREF.exec(attributes)?.[1].split(/[?#]/)[0].split('/').filter(Boolean).pop();
        if (!label || !pid) {
            continue;
        }
        const time = LABEL_TIME.exec(label);
        const month = time ? MONTHS.indexOf(time[2].toLowerCase()) : -1;
        if (time && month >= 0) {
            found.push({ pid, start: ukTimeToEpoch(year, month, Number(time[1]), Number(time[3]), Number(time[4])) });
        }
    }
    return found;
}

/**
 * @param html the schedule page
 * @param url  the address it came from, which says which year the listing is for
 * @param now  programmes starting after this are left out, as they can't be downloaded yet
 */
export function parseSchedulePage(html: string, url: string = '', now: Date = new Date()): string[] {
    const year = parseInt(URL_DATE.exec(url)?.[1] ?? '') || now.getFullYear();
    const broadcasts = broadcastsFromStructuredData(html) ?? broadcastsFromListing(html, year);
    const cutoff = now.getTime();
    return [...new Set(broadcasts.filter(({ start }) => start <= cutoff).map(({ pid }) => pid))];
}
