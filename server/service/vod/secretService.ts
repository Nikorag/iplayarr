import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

import { getDatabase } from '../../db/database';

/**
 * Source credentials (and playlist URLs, which routinely carry tokens) are encrypted with AES-256-GCM before they
 * reach the database. The key comes from SECRET_KEY if set, otherwise a random key is generated on first use and
 * kept in the database's meta table. Set SECRET_KEY if you want the key to live apart from the data it protects.
 */
const PREFIX = 'v1';
let keyPromise: Promise<Buffer> | undefined;

async function loadKey(): Promise<Buffer> {
    const fromEnv = process.env.SECRET_KEY;
    if (fromEnv) {
        return createHash('sha256').update(fromEnv).digest();
    }
    const db = await getDatabase();
    let stored = await db.metaGet('vod_secret_key');
    if (!stored) {
        stored = randomBytes(32).toString('hex');
        await db.metaSet('vod_secret_key', stored);
        // Another process may have raced us: whoever wrote last wins, so read it back
        stored = (await db.metaGet('vod_secret_key')) ?? stored;
    }
    return Buffer.from(stored, 'hex');
}

const getKey = () => (keyPromise ??= loadKey().catch((error) => {
    keyPromise = undefined;
    throw error;
}));

const secretService = {
    async encrypt(plain: string): Promise<string> {
        const key = await getKey();
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const data = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()]);
        return [PREFIX, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
    },

    async decrypt(encrypted: string): Promise<string> {
        const [version, iv, tag, data] = encrypted.split(':');
        if (version !== PREFIX || !iv || !tag || data === undefined) {
            throw new Error('Stored credentials are in an unrecognised format');
        }
        const decipher = createDecipheriv('aes-256-gcm', await getKey(), Buffer.from(iv, 'base64'));
        decipher.setAuthTag(Buffer.from(tag, 'base64'));
        try {
            return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf-8');
        } catch {
            throw new Error('Stored credentials could not be decrypted. Has SECRET_KEY changed? Edit the source and re-enter its credentials.');
        }
    },

    async encryptJson(value: unknown): Promise<string> {
        return secretService.encrypt(JSON.stringify(value));
    },

    async decryptJson<T>(encrypted: string): Promise<T> {
        return JSON.parse(await secretService.decrypt(encrypted)) as T;
    },

    /** Keyed signature, so a playback link can be trusted without carrying the API key or any provider credential */
    async sign(data: string): Promise<string> {
        return createHmac('sha256', await getKey()).update(`playback:${data}`).digest('hex').slice(0, 40);
    },

    async verify(data: string, signature: string): Promise<boolean> {
        const expected = Buffer.from(await secretService.sign(data));
        const given = Buffer.from(String(signature ?? ''));
        return expected.length === given.length && timingSafeEqual(expected, given);
    },

    /** Test hook */
    reset(): void {
        keyPromise = undefined;
    },
};

export default secretService;
