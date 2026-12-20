import postgres from 'postgres';
import { createAccountDatabase } from './account.js';

/** Node handle for the regional account database. */
export type AccountDatabase = ReturnType<typeof createAccountDatabase>;

/** Opens the regional account database from the Node runtime configuration. */
export function createNodeDatabase(databaseUrl = process.env.DATABASE_URL): AccountDatabase {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for services/account');
  }

  return createAccountDatabase(postgres(databaseUrl, {
    max: Number(process.env.ACCOUNT_DB_POOL_SIZE ?? 5)
  }));
}
