import { drizzleAdapter } from '@superfunctions/db/adapters/drizzle';
import type { Adapter } from '@superfunctions/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { billingDiscountTiers } from '../billing/eligibility/discount-tiers.schema.js';
import * as authSchema from './generated/authfn-schema.js';
import * as billfnSchema from './generated/billfn/billfn-schema.js';
import { requireSecureRemotePostgresUrl } from './postgres-security.js';
import type { AccountWorkerEnv } from '../worker-env.js';

export function createCloudflareDatabase(env: AccountWorkerEnv): { adapter: Adapter; close(): Promise<void> } {
  const hyperdriveConnectionString = env.ACCOUNT_DB?.connectionString;
  const connectionString = hyperdriveConnectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('ACCOUNT_DB Hyperdrive binding or DATABASE_URL is required');
  }
  if (hyperdriveConnectionString === undefined) {
    requireSecureRemotePostgresUrl(connectionString);
  }

  const sql = postgres(connectionString, {
    max: 1,
    prepare: false
  });
  const db = drizzle(sql, {
    schema: { ...authSchema, ...billfnSchema, billingDiscountTiers }
  });

  return {
    adapter: drizzleAdapter({
      db,
      dialect: 'postgres'
    }),
    close: async () => {
      await sql.end({
        timeout: 1
      });
    }
  };
}
