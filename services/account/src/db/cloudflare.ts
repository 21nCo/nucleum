import postgres from 'postgres';
import type { AccountWorkerEnv } from '../worker-env.js';
import { createAccountDatabase } from './account.js';

/** Opens the regional account database through Hyperdrive or the local URL. */
export function createCloudflareDatabase(env: AccountWorkerEnv) {
  const connectionString = env.ACCOUNT_DB?.connectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('ACCOUNT_DB Hyperdrive binding or DATABASE_URL is required');
  }

  return createAccountDatabase(postgres(connectionString, {
    max: 1,
    prepare: false
  }));
}
