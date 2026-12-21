import process from 'node:process';
import { drizzleAdapter } from '@superfunctions/db/adapters/drizzle';
import { drizzle } from 'drizzle-orm/postgres-js';
import { ACCOUNT_AUTH_NAMESPACE } from '../src/auth/constants.js';
import {
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl
} from '../src/db/authfn-migration-client.js';
import * as authSchema from '../src/db/generated/authfn-schema.js';
import { backfillAccountPlacements } from '../src/lookup/backfill.js';
import { createAccountLookupStore } from '../src/lookup/dynamodb.js';

const USAGE =
  'Usage: tsx scripts/backfill-placements.ts --region=<regionId> [--page-size=<n>] [--namespace=<ns>] [--index-id=<id>]';

interface CliOptions {
  regionId: string;
  pageSize?: number;
  namespace?: string;
  indexId?: string;
}

function parseCliOptions(argv: string[], env: NodeJS.ProcessEnv): CliOptions {
  let regionId = env.ACCOUNT_REGION_ID?.trim();
  let pageSize: number | undefined;
  let namespace = env.AUTHFN_NAMESPACE?.trim() || ACCOUNT_AUTH_NAMESPACE;
  let indexId = env.AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID?.trim();

  for (const arg of argv) {
    if (arg.startsWith('--region=')) {
      regionId = arg.slice('--region='.length).trim();
    } else if (arg.startsWith('--region-id=')) {
      regionId = arg.slice('--region-id='.length).trim();
    } else if (arg.startsWith('--page-size=')) {
      const parsed = Number(arg.slice('--page-size='.length).trim());
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --page-size value. ${USAGE}`);
      }
      pageSize = parsed;
    } else if (arg.startsWith('--namespace=')) {
      namespace = arg.slice('--namespace='.length).trim();
    } else if (arg.startsWith('--index-id=')) {
      indexId = arg.slice('--index-id='.length).trim();
    } else if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}. ${USAGE}`);
    }
  }

  if (!regionId) {
    throw new Error(`A region ID is required via --region=<regionId> or ACCOUNT_REGION_ID. ${USAGE}`);
  }

  return { regionId, pageSize, namespace, indexId };
}

/**
 * One-off, idempotent CLI runner that backfills AuthFn identity and personal
 * access token placements for one regional Postgres database into the
 * configured lookup store. Prints only non-secret summary counts.
 */
async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2), process.env);
  const lookupStore = createAccountLookupStore();
  if (!lookupStore) {
    throw new Error('AUTHFN_REGION_LOOKUP_TABLE is required to backfill placements from Node');
  }

  const target = parseAuthfnDatabaseUrl(process.env);
  const sql = openAuthfnMigrationClient(target, {
    max: Number(process.env.ACCOUNT_DB_POOL_SIZE ?? 5)
  });

  try {
    const db = drizzle(sql, { schema: authSchema });
    const database = drizzleAdapter({ db, dialect: 'postgres' });
    const result = await backfillAccountPlacements({
      database,
      lookupStore,
      regionId: options.regionId,
      namespace: options.namespace,
      indexId: options.indexId,
      pageSize: options.pageSize
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`placements:backfill failed: ${message}`);
  process.exitCode = 1;
});
