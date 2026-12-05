import { timingSafeEqual } from 'crypto';
import path from 'path';

/** Constant-time string comparison, so secrets (API key, reset token) can't be guessed a character at a time. */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') {
        return false;
    }
    const [bufferA, bufferB] = [Buffer.from(a), Buffer.from(b)];
    return bufferA.length === bufferB.length && timingSafeEqual(bufferA, bufferB);
}

// BBC programme ids are short lowercase alphanumerics (b00vjgsh, m001kscd, p0fq3s31). Nothing that could act as a
// path (separators, dots) or as a command line option (a leading dash) is allowed.
const PID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/** A pid ends up in a directory name and on a command line, so only accept what a real one looks like. */
export function isValidPid(pid: unknown): pid is string {
    return typeof pid === 'string' && PID_REGEX.test(pid);
}

/**
 * An NZB name becomes a file name in the complete directory. Strip anything that could move it elsewhere
 * (path separators, "..", control characters) while leaving ordinary release names untouched.
 */
export function sanitiseFileName(name: unknown): string {
    const cleaned = String(name ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[\\/]+/g, '.')
        .replace(/\.{2,}/g, '.')
        .replace(/^[.\s-]+/, '')
        .trim();
    return cleaned || 'Unknown';
}

/** True if `child` is `parent` or sits somewhere beneath it. */
export function isInsideDirectory(parent: string, child: string): boolean {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** A value passed to a command as a positional argument must not be mistaken for an option. */
export function stripLeadingDashes(value: string): string {
    return value.replace(/^-+/, '');
}
