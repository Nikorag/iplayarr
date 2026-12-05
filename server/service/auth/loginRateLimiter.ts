/**
 * Slows down password guessing: after too many failed logins from one address, or against one username,
 * further attempts are refused until the window has passed. Held in memory, so it resets on restart.
 */
export const MAX_FAILED_ATTEMPTS = 10;
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10000;

interface Attempts {
    count: number;
    resetAt: number;
}

const attempts = new Map<string, Attempts>();

const current = (key: string, now: number): Attempts | undefined => {
    const entry = attempts.get(key);
    if (entry && entry.resetAt <= now) {
        attempts.delete(key);
        return undefined;
    }
    return entry;
};

const loginRateLimiter = {
    /** Seconds until another attempt is allowed for any of these keys, or 0 if one is allowed now. */
    retryAfterSeconds: (keys: string[], now: number = Date.now()): number => {
        let wait = 0;
        for (const key of keys) {
            const entry = current(key, now);
            if (entry && entry.count >= MAX_FAILED_ATTEMPTS) {
                wait = Math.max(wait, Math.ceil((entry.resetAt - now) / 1000));
            }
        }
        return wait;
    },

    recordFailure: (keys: string[], now: number = Date.now()): void => {
        if (attempts.size > MAX_TRACKED) {
            for (const key of attempts.keys()) {
                current(key, now);
            }
            if (attempts.size > MAX_TRACKED) {
                attempts.clear();
            }
        }
        for (const key of keys) {
            const entry = current(key, now);
            if (entry) {
                entry.count++;
            } else {
                attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
            }
        }
    },

    recordSuccess: (keys: string[]): void => {
        keys.forEach((key) => attempts.delete(key));
    },

    reset: (): void => {
        attempts.clear();
    },
};

export default loginRateLimiter;
