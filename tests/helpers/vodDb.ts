import path from 'path';

import { SqliteDriver } from '../../server/db/sqliteDriver';

let driver: SqliteDriver | undefined;

export const freshDb = (): SqliteDriver => {
    driver = new SqliteDriver(':memory:', path.join(process.cwd(), 'drizzle', 'sqlite'));
    return driver;
};
export const currentDb = (): SqliteDriver => driver ?? freshDb();
export const closeDb = async () => {
    await driver?.close();
    driver = undefined;
};
