import path from 'path';

import { isInsideDirectory, sanitiseFileName } from '../../utils/security';

/** One path segment: Unicode letters are kept, anything a filesystem dislikes goes, and it cannot be "." or ".." */
export function sanitiseSegment(value: unknown, maxLength = 120): string {
    const cleaned = String(value ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f<>:"|?*\\/]/g, ' ')
        .replace(/\s+/g, '.')
        .replace(/\.{2,}/g, '.')
        .replace(/^[.\s-]+|[.\s]+$/g, '');
    return sanitiseFileName(Array.from(cleaned).slice(0, maxLength).join(''));
}

const pad = (n: number) => String(n).padStart(2, '0');

export interface NamingInput {
    mediaType: 'movie' | 'series';
    title: string;
    year?: number | null;
    season?: number;
    episode?: number;
    episodeTitle?: string | null;
}

/**
 * Same dotted style as the rest of iPlayarr's names ("Title.S01E02.Episode.Title"), organised into folders that media
 * servers understand: Movies/<Title.Year>/ and TV/<Show>/Season 01/.
 */
export function vodNaming(input: NamingInput): { name: string; folders: string[] } {
    const title = sanitiseSegment(input.title);
    if (input.mediaType === 'movie') {
        const name = sanitiseSegment(input.year ? `${title}.${input.year}` : title);
        return { name, folders: ['Movies', name] };
    }
    const season = input.season ?? 0;
    const episodeCode = `S${pad(season)}E${pad(input.episode ?? 0)}`;
    const name = sanitiseSegment(`${title}.${episodeCode}${input.episodeTitle ? `.${input.episodeTitle}` : ''}`, 160);
    return { name, folders: ['TV', title, `Season ${pad(season)}`] };
}

/** Joins onto the complete directory and refuses anything that would escape it */
export function resolveInside(root: string, folders: string[], fileName: string): string {
    const target = path.join(root, ...folders.map((folder) => sanitiseSegment(folder)), sanitiseSegment(fileName, 200));
    if (!isInsideDirectory(root, target) || path.resolve(target) === path.resolve(root)) {
        throw new Error(`Refusing to write outside the complete directory: ${target}`);
    }
    return target;
}

/** Containers that ffmpeg can copy into without re-encoding for what providers typically serve */
export function outputContainer(sourceExtension?: string): { extension: string; format: string } {
    const ext = (sourceExtension ?? '').toLowerCase().replace(/^\./, '');
    if (['mp4', 'm4v', 'mov'].includes(ext)) return { extension: 'mp4', format: 'mp4' };
    // Matroska takes almost any codec, so it is the safe home for ts, avi, flv, webm, hls and anything unknown
    return { extension: 'mkv', format: 'matroska' };
}
