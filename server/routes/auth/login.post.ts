import { defineEventHandler, getRequestIP, readBody, setHeader, setResponseStatus } from 'h3';

import loginRateLimiter from '../../service/auth/loginRateLimiter';
import sessionService from '../../service/auth/sessionService';
import configService from '../../service/configService';
import { IplayarrParameter } from '../../types/IplayarrParameters';
import { ApiError, ApiResponse } from '../../types/responses/ApiResponse';
import { safeEqual } from '../../utils/security';
import { comparePassword, hashPassword, isLegacyMD5Hash, md5 } from '../../utils/Utils';

// Compared against when the username is wrong, so that a bad username takes as long to reject as a bad password
const DUMMY_HASH = '$2b$10$4fiP4.TMyY3v08NQaQGPR.8HBbqXUlTNbQ11YWpTT9ptMCZFCRoeq';

export default defineEventHandler(async (event) => {
    const [AUTH_USERNAME, AUTH_PASSWORD] = await Promise.all([
        configService.getParameter(IplayarrParameter.AUTH_USERNAME),
        configService.getParameter(IplayarrParameter.AUTH_PASSWORD),
    ]);
    const body = (await readBody(event).catch(() => undefined)) ?? {};
    const username: unknown = body.username;
    const password: unknown = body.password;

    // The socket address, not X-Forwarded-For, which anyone can set to dodge the limit
    const limitKeys = [`ip:${getRequestIP(event) ?? 'unknown'}`, `user:${String(username ?? '').toLowerCase()}`];
    const retryAfter = loginRateLimiter.retryAfterSeconds(limitKeys);
    if (retryAfter > 0) {
        setResponseStatus(event, 429);
        setHeader(event, 'Retry-After', retryAfter);
        return {
            error: ApiError.INVALID_CREDENTIALS,
            message: `Too many failed logins. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
        } as ApiResponse;
    }

    const reject = () => {
        loginRateLimiter.recordFailure(limitKeys);
        setResponseStatus(event, 401);
        return { error: ApiError.INVALID_CREDENTIALS } as ApiResponse;
    };

    if (typeof username !== 'string' || typeof password !== 'string' || !AUTH_PASSWORD) {
        return reject();
    }

    const usernameValid = safeEqual(username, AUTH_USERNAME);
    let passwordValid = false;

    if (isLegacyMD5Hash(AUTH_PASSWORD)) {
        // Stored password is a legacy MD5 hash — compare with MD5, then migrate to bcrypt
        passwordValid = safeEqual(md5(password), AUTH_PASSWORD);
        if (passwordValid && usernameValid) {
            const bcryptHash = await hashPassword(password);
            await configService.setParameter(IplayarrParameter.AUTH_PASSWORD, bcryptHash);
        }
    } else {
        // Stored password is a bcrypt hash
        passwordValid = await comparePassword(password, usernameValid ? AUTH_PASSWORD : DUMMY_HASH).catch(() => false);
    }

    if (!usernameValid || !passwordValid) {
        return reject();
    }

    loginRateLimiter.recordSuccess(limitKeys);
    // A fresh session id for the logged in session
    const session = await sessionService.regenerate(event);
    session.data.user = { username };
    await sessionService.save(event);
    return { status: true };
});
