import { SqliteDriver } from '../../server/db/sqliteDriver';
import { QueuedStorage } from '../../server/types/QueuedStorage';

let driver: SqliteDriver;

jest.mock('../../server/db/database', () => ({ getDatabase: () => Promise.resolve(driver) }));

describe('QueuedStorage', () => {
    let storage: QueuedStorage;

    beforeEach(() => {
        driver = new SqliteDriver(':memory:', 'drizzle/sqlite');
        storage = new QueuedStorage();
    });

    afterEach(() => driver.close());

    it('stores and retrieves JSON values', async () => {
        await storage.setItem('config', { a: 1 });
        expect(await storage.getItem('config')).toEqual({ a: 1 });
    });

    it('returns undefined for missing keys', async () => {
        expect(await storage.getItem('missing')).toBeUndefined();
    });

    it('overwrites existing values', async () => {
        await storage.setItem('k', 1);
        await storage.setItem('k', 2);
        expect(await storage.getItem('k')).toBe(2);
    });

    it('lists keys and values', async () => {
        await storage.setItem('key1', { a: 1 });
        await storage.setItem('key2', { b: 2 });

        expect((await storage.keys()).sort()).toEqual(['key1', 'key2']);
        expect(await storage.values()).toEqual(expect.arrayContaining([{ a: 1 }, { b: 2 }]));
    });

    it('removes items', async () => {
        await storage.setItem('key1', 'x');
        await storage.removeItem('key1');
        expect(await storage.getItem('key1')).toBeUndefined();
    });

    it('applies un-awaited operations in order', async () => {
        storage.setItem('k', 'first');
        storage.setItem('k', 'second');
        storage.removeItem('k');
        storage.setItem('k', 'last');
        expect(await storage.getItem('k')).toBe('last');
    });

    describe('update', () => {
        it('starts from undefined for a missing key and returns what was stored', async () => {
            const result = await storage.update<number[]>('list', (current) => [...(current ?? []), 1]);

            expect(result).toEqual([1]);
            expect(await storage.getItem('list')).toEqual([1]);
        });

        it('does not lose changes when many updates are issued at once', async () => {
            // A read followed by a separate write would have every one of these start from the same empty list
            await Promise.all(
                Array.from({ length: 25 }, (_, i) =>
                    storage.update<number[]>('history', async (current) => {
                        await new Promise((resolve) => setTimeout(resolve, 1));
                        return [...(current ?? []), i];
                    })
                )
            );

            expect(await storage.getItem('history')).toEqual(Array.from({ length: 25 }, (_, i) => i));
        });

        it('leaves the stored value alone if the change throws, and carries on working', async () => {
            await storage.setItem('k', 1);
            await expect(
                storage.update('k', () => {
                    throw new Error('nope');
                })
            ).rejects.toThrow('nope');

            expect(await storage.getItem('k')).toBe(1);
            expect(await storage.update<number>('k', (current) => (current ?? 0) + 1)).toBe(2);
        });
    });
});
