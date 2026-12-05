import loginRateLimiter, { MAX_FAILED_ATTEMPTS, WINDOW_MS } from '../../server/service/auth/loginRateLimiter';

describe('loginRateLimiter', () => {
    beforeEach(() => loginRateLimiter.reset());

    it('allows attempts until the limit is reached', () => {
        for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) {
            loginRateLimiter.recordFailure(['ip:1.2.3.4']);
        }
        expect(loginRateLimiter.retryAfterSeconds(['ip:1.2.3.4'])).toBe(0);

        loginRateLimiter.recordFailure(['ip:1.2.3.4']);
        expect(loginRateLimiter.retryAfterSeconds(['ip:1.2.3.4'])).toBeGreaterThan(0);
    });

    it('blocks if any one of the keys is over the limit, and leaves others alone', () => {
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
            loginRateLimiter.recordFailure(['user:admin']);
        }
        expect(loginRateLimiter.retryAfterSeconds(['ip:9.9.9.9', 'user:admin'])).toBeGreaterThan(0);
        expect(loginRateLimiter.retryAfterSeconds(['ip:9.9.9.9', 'user:someone'])).toBe(0);
    });

    it('lets attempts through again once the window has passed', () => {
        const start = 1_000_000;
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
            loginRateLimiter.recordFailure(['ip:1.2.3.4'], start);
        }
        expect(loginRateLimiter.retryAfterSeconds(['ip:1.2.3.4'], start + 1000)).toBe(Math.ceil((WINDOW_MS - 1000) / 1000));
        expect(loginRateLimiter.retryAfterSeconds(['ip:1.2.3.4'], start + WINDOW_MS)).toBe(0);
    });

    it('forgets failures after a successful login', () => {
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
            loginRateLimiter.recordFailure(['ip:1.2.3.4']);
        }
        loginRateLimiter.recordSuccess(['ip:1.2.3.4']);
        expect(loginRateLimiter.retryAfterSeconds(['ip:1.2.3.4'])).toBe(0);
    });
});
