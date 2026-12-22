import { readFileSync } from 'node:fs';
import process from 'node:process';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import { drizzleAdapter } from '@superfunctions/db/adapters/drizzle';
import { drizzle } from 'drizzle-orm/postgres-js';
import { ACCOUNT_AUTH_NAMESPACE } from '../src/auth/constants.js';
import {
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl
} from '../src/db/authfn-migration-client.js';
import * as authSchema from '../src/db/generated/authfn-schema.js';
import { backfillAccountPlacements } from '../src/lookup/backfill.js';
import { createAccountCloudflareLookupStore } from '../src/lookup/cloudflare-do.js';
import { createAccountLookupStore } from '../src/lookup/dynamodb.js';
import { applyCloudflareCredentialAliases } from '../../../tools/cloudflare/credential-aliases.mjs';
import { startPlacementRelay } from './placement-relay.js';

const USAGE =
  'Usage: tsx scripts/backfill-placements.ts --region=<regionId> [--environment=<dev|pre|live>] [--page-size=<n>] [--namespace=<ns>] [--index-id=<id>]';

const DEPLOYED_ENVIRONMENTS = ['dev', 'pre', 'live'];

/** The parts of `config/environments.json` the backfill reads. */
interface AccountEnvironmentsConfig {
  workerNamePrefix: string;
  compatibilityDate: string;
  compatibilityFlags: string[];
  namespace: string;
  environments: Record<
    string,
    {
      lookupWorkerName: string;
      cloudflareCredentialsEnv?: { accountId: string; token: string };
      regions: Record<string, unknown>;
    }
  >;
}

interface CliOptions {
  regionId: string;
  environment?: string;
  pageSize?: number;
  namespace?: string;
  indexId?: string;
}

function parseCliOptions(argv: string[], env: NodeJS.ProcessEnv): CliOptions {
  let regionId = env.ACCOUNT_REGION_ID?.trim();
  let pageSize: number | undefined;
  let environment: string | undefined;
  let namespace = env.AUTHFN_NAMESPACE?.trim() || undefined;
  let indexId = env.AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID?.trim();

  for (const arg of argv) {
    if (arg.startsWith('--region=')) {
      regionId = arg.slice('--region='.length).trim();
    } else if (arg.startsWith('--region-id=')) {
      regionId = arg.slice('--region-id='.length).trim();
    } else if (arg.startsWith('--environment=')) {
      environment = arg.slice('--environment='.length).trim();
      if (!DEPLOYED_ENVIRONMENTS.includes(environment)) {
        throw new Error(`Invalid --environment value. ${USAGE}`);
      }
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

  return { regionId, environment, pageSize, namespace, indexId };
}

interface OpenedLookupStore {
  store: ConditionalKVStoreAdapter;
  namespace: string;
  close(): Promise<void>;
}

/**
 * Opens the lookup store the run writes to: the environment's deployed
 * `AUTHFN_REGION_LOOKUP` Durable Object with `--environment`, otherwise the
 * Node service's DynamoDB table.
 */
async function openLookupStore(options: CliOptions): Promise<OpenedLookupStore> {
  if (!options.environment) {
    const store = createAccountLookupStore();
    if (!store) {
      throw new Error(
        `Pass --environment for a deployed Worker environment, or set AUTHFN_REGION_LOOKUP_TABLE for the Node service. ${USAGE}`
      );
    }
    return { store, namespace: options.namespace ?? ACCOUNT_AUTH_NAMESPACE, close: async () => {} };
  }

  const config = JSON.parse(
    readFileSync(new URL('../config/environments.json', import.meta.url), 'utf8')
  ) as AccountEnvironmentsConfig;
  const target = config.environments[options.environment];
  if (!target.regions[options.regionId]) {
    throw new Error(`Unknown ${options.environment} region: ${options.regionId}`);
  }
  if (options.namespace && options.namespace !== config.namespace) {
    throw new Error(`The deployed Workers use the AuthFn namespace ${config.namespace}`);
  }
  const credentials = target.cloudflareCredentialsEnv;
  if (credentials && !applyCloudflareCredentialAliases(credentials)) {
    throw new Error(`Set ${credentials.accountId} (and optionally ${credentials.token}) first`);
  }
  const relay = await startPlacementRelay({
    workerName: `${config.workerNamePrefix}-${options.environment}-placement-backfill`,
    lookupWorkerName: target.lookupWorkerName,
    compatibilityDate: config.compatibilityDate,
    compatibilityFlags: config.compatibilityFlags
  });
  return {
    store: createAccountCloudflareLookupStore(relay.namespace, config.namespace),
    namespace: config.namespace,
    close: relay.stop
  };
}

/**
 * One-off, idempotent CLI runner that backfills AuthFn identity and personal
 * access token placements for one regional Postgres database into the
 * configured lookup store. Prints only non-secret summary counts.
 */
async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2), process.env);
  const target = parseAuthfnDatabaseUrl(process.env);
  const lookup = await openLookupStore(options);
  try {
    const sql = openAuthfnMigrationClient(target, {
      max: Number(process.env.ACCOUNT_DB_POOL_SIZE ?? 5)
    });
    try {
      const db = drizzle(sql, { schema: authSchema });
      const result = await backfillAccountPlacements({
        database: drizzleAdapter({ db, dialect: 'postgres' }),
        lookupStore: lookup.store,
        regionId: options.regionId,
        namespace: lookup.namespace,
        indexId: options.indexId,
        pageSize: options.pageSize
      });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await sql.end({ timeout: 5 });
    }
  } finally {
    await lookup.close();
  }
}

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`placements:backfill failed: ${message}`);
  process.exitCode = 1;
});
