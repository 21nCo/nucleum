import { createAsyncLocalRequestContext } from "@superfunctions/observability/node";
import { Hono } from "hono";
import { buildAccountServices, registerCoreRoutes } from "./app.js";
import { withWorkerEnrollmentSettings } from "./auth/totp-enrollment.js";
import { createAccountTotpKeyResolver } from "./auth/totp-key.js";
import { createCloudflareDatabase } from "./db/cloudflare.js";
import { createCloudflareSyncDatabase } from "./db/sync-cloudflare.js";
import { isAccountBillingEnabled } from "./billing/server.js";
import {
  createCloudflareFileDatabase,
  type AccountFileDatabase
} from "./files/database.js";
import {
  closeAfterDeferredWork,
  createFileDeferredWork
} from "./files/deferred.js";
import {
  createFileProcessingConsumer,
  createQueuedFileProcessing,
  readFileProcessingMode,
  runScheduledFileCleanup
} from "./files/processing.js";
import { createAccountFileStorage } from "./files/storage.js";
import { runScheduledAccountPurges } from "./datafn/account-purges.js";
import {
  countPendingFileDeletionEvents,
  isCommitDeletionMode,
  readCommitDeletionSecrets
} from "./datafn/file-deletions.js";
import type { KvIdentityCheck } from "./datafn/server.js";
import { resolveInterfaceRouting } from "./interfaces/routing.js";
import { createAccountCloudflareLookupStore } from "./lookup/cloudflare-do.js";
import { createLogger } from "./logging.js";
import { createAccountObservability as createObservability } from "./observability/events.js";
import { createAccountCloudflareRuntimeStores } from "./runtime-stores.js";
import {
  createDiagnosticReportStore,
  runScheduledDiagnosticReportCleanup
} from "./support/diagnostic-report-store.js";
import type {
  AccountWorkerEnv,
  CloudflareSecretsStoreBinding
} from "./worker-env.js";

export { AuthFnRegionLookupDurableObject } from "./lookup/cloudflare-do.js";
export { AccountRuntimeStoresDurableObject } from "./runtime-stores.js";
export { FileProcessingContainer } from "./files/processing-container.js";

const SECRETS_STORE_ENV_KEYS = new Set([
  "RESEND_API_KEY",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "APPLE_OAUTH_CLIENT_ID",
  "APPLE_JWT",
  "APPLE_OAUTH_CLIENT_SECRET",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "DATAFN_OPENSEARCH_URL",
  "DATAFN_OPENSEARCH_API_KEY",
  "DATAFN_COMMIT_EVENT_SECRET",
  "FILEFN_R2_ACCOUNT_ID",
  "FILEFN_R2_ACCESS_KEY_ID",
  "FILEFN_R2_SECRET_ACCESS_KEY",
  "BILLFN_DODO_API_KEY",
  "BILLFN_DODO_WEBHOOK_SECRET",
  "BILLFN_INTERNAL_TOKEN",
  "BILLFN_OPS_TOKEN"
]);

/** Secrets read only where they are used, never copied to the process environment. */
const RUNTIME_ONLY_SECRETS = new Set([
  "AUTHFN_TOTP_ENCRYPTION_KEY",
  "INTERFACES_ROUTING_KEYRING"
]);

/** Settings read from each request's own bindings, never copied to the process environment. */
const REQUEST_ONLY_SETTINGS = new Set([
  "AUTHFN_TOTP_ENROLLMENT_OPEN",
  "AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS"
]);

/** Name of the region's processing container instance. */
const FILE_PROCESSING_CONTAINER_NAME = "file-processing";
/** Checked once per isolate, which serves one sync database. */
const syncKvIdentity: KvIdentityCheck = {};

export default {
  async fetch(
    request: Request,
    env: AccountWorkerEnv,
    ctx?: ExecutionContext
  ): Promise<Response> {
    const scope = await openWorkerScope(env, ctx, request);
    const app = new Hono();
    registerCoreRoutes(app, scope.services);

    try {
      return await withWorkerEnrollmentSettings(env, () => app.fetch(request, env));
    } finally {
      await scope.close();
    }
  },

  /**
   * Consumer of the region's `filefn.processing` queue (bound only when
   * `fileProcessingMode` is `remote` or `both`): forwards each job to the
   * region's processing container.
   */
  async queue(batch: MessageBatch, env: AccountWorkerEnv): Promise<void> {
    const containers = env.FILEFN_PROCESSING_CONTAINER;
    if (!containers) {
      throw new Error("FILEFN_PROCESSING_CONTAINER binding is required to consume file processing jobs");
    }
    await createFileProcessingConsumer({
      container: () =>
        containers.get(containers.idFromName(FILE_PROCESSING_CONTAINER_NAME)),
      logger: createLogger()
    }).queue(batch);
  },

  /**
   * Hourly cron, in every `fileProcessingMode`: upload and deletion upkeep,
   * then the purges of deleted accounts, then the removal of expired
   * diagnostic reports, then in `commit` deletion mode the drain and count of
   * pending file deletion events; each is attempted even when another fails.
   */
  async scheduled(
    _controller: ScheduledController,
    env: AccountWorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    const scope = await openWorkerScope(env, ctx);
    try {
      const failures: unknown[] = [];
      for (const task of [runScheduledFileCleanup, runScheduledAccountPurges]) {
        try {
          await task(scope.services, scope.logger);
        } catch (error) {
          failures.push(error);
        }
      }
      if (scope.diagnosticReports) {
        try {
          await runScheduledDiagnosticReportCleanup(scope.diagnosticReports, scope.logger);
        } catch (error) {
          failures.push(error);
        }
      }
      if (isCommitDeletionMode(env)) {
        try {
          await scope.services.drainFileDeletionEvents();
        } catch (error) {
          failures.push(error);
          scope.logger.error("nucleus account file deletion event drain failed", { error });
        }
        try {
          const pending = await countPendingFileDeletionEvents(scope.syncDatabase());
          scope.logger.info("nucleus account file deletion events pending", { ...pending });
        } catch (error) {
          failures.push(error);
          scope.logger.error("nucleus account file deletion event count failed", { error });
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, "Scheduled account upkeep failed");
      }
    } finally {
      await scope.close();
    }
  }
};

/**
 * Builds the account services for one Worker invocation (a request or a
 * scheduled event) and returns them with the close that releases their
 * resources once deferred FileFn work settles. Diagnostic reports have a store
 * only where the environment names a sync database to keep them in.
 */
async function openWorkerScope(
  env: AccountWorkerEnv,
  ctx: ExecutionContext | undefined,
  request?: Request
) {
  (globalThis as typeof globalThis & { ctx?: ExecutionContext }).ctx = ctx;
  const globalProcess = globalThis as unknown as {
    process?: {
      env: Record<string, string>;
    };
  };
  globalProcess.process ??= {
    env: {}
  };
  await copyWorkerEnvToProcessEnv(env, globalProcess.process.env);
  const commitEventValue = isCommitDeletionMode(env)
    ? await readWorkerEnvValue("DATAFN_COMMIT_EVENT_SECRET", env.DATAFN_COMMIT_EVENT_SECRET)
    : undefined;
  const commitDeletionConfig = {
    FILEFN_DELETION_MODE: env.FILEFN_DELETION_MODE,
    DATAFN_COMMIT_EVENT_SECRET: commitEventValue
  };

  const logger = createLogger();
  const database = createCloudflareDatabase(env);
  let syncDatabase:
    | ReturnType<typeof createCloudflareSyncDatabase>
    | undefined;
  const openSyncDatabase = () => {
    syncDatabase ??= createCloudflareSyncDatabase(env);
    return syncDatabase.adapter;
  };
  const diagnosticReports = env.SYNC_DB || env.DATAFN_DATABASE_URL
    ? createDiagnosticReportStore(openSyncDatabase)
    : undefined;
  let fileDatabase: AccountFileDatabase | undefined;
  const fileDeferredWork = createFileDeferredWork(ctx, (error) => {
    logger.error("nucleus account deferred file work failed", { error });
  });
  const workerEnv = globalProcess.process.env;
  const observability = createObservability(logger, undefined, {
    requestContext: createAsyncLocalRequestContext()
  });
  const workerColo = request ? readWorkerColo(request) : undefined;
  const regionLookupStore = env.AUTHFN_REGION_LOOKUP
    ? createAccountCloudflareLookupStore(env.AUTHFN_REGION_LOOKUP)
    : undefined;
  const totpKey = env.AUTHFN_TOTP_ENCRYPTION_KEY;
  const routingKeyring = env.INTERFACES_ROUTING_KEYRING;
  const services = buildAccountServices({
    infra: {
      database: database.adapter,
      syncDatabase: openSyncDatabase,
      diagnosticReports,
      syncKvIdentity,
      stores: createAccountCloudflareRuntimeStores(env),
      logger,
      billing: isAccountBillingEnabled(env)
        ? { env: () => readWorkerBillingEnv(env) }
        : undefined,
      files: {
        database: () => {
          fileDatabase ??= createCloudflareFileDatabase(env);
          return fileDatabase.adapter;
        },
        storage: (regionId) => createAccountFileStorage(workerEnv, regionId),
        runtime: ctx ? fileDeferredWork.runtime : undefined,
        commitDeletionSecrets: () => readCommitDeletionSecrets(commitDeletionConfig),
        processing: () =>
          createQueuedFileProcessing({
            mode: readFileProcessingMode(env.FILEFN_PROCESSING_MODE),
            queue: env.FILEFN_PROCESSING_QUEUE
          })
      }
    },
    deployment: {
      regionLookupStore,
      interfaceRouting: resolveInterfaceRouting(
        env.ACCOUNT_INTERFACES_ROUTING,
        async () =>
          typeof routingKeyring === "string"
            ? routingKeyring
            : routingKeyring?.get()
      ),
      observability,
      resolveClientIp: readCloudflareClientIp,
      workerColo
    },
    integrations: {
      twoFactorKeyResolver: createAccountTotpKeyResolver(() =>
        typeof totpKey === "string" ? totpKey : totpKey?.get()
      )
    }
  });

  const closeRequestResources = async (): Promise<void> => {
    try {
      await services.close();
    } finally {
      try {
        await syncDatabase?.close();
      } finally {
        try {
          await fileDatabase?.close();
        } finally {
          await database.close();
        }
      }
    }
  };

  return {
    services,
    logger,
    syncDatabase: openSyncDatabase,
    diagnosticReports,
    close: () =>
      closeAfterDeferredWork({
        ctx,
        deferred: fileDeferredWork,
        close: closeRequestResources,
        onError: (error) => {
          logger.error("nucleus account deferred close failed", { error });
        }
      })
  };
}

async function copyWorkerEnvToProcessEnv(
  env: AccountWorkerEnv,
  target: Record<string, string>
): Promise<void> {
  for (const [key, value] of Object.entries(env)) {
    if (RUNTIME_ONLY_SECRETS.has(key) || REQUEST_ONLY_SETTINGS.has(key) || key.startsWith("BILLFN_")) continue;
    if (key === "DATAFN_COMMIT_EVENT_SECRET" || key === "FILEFN_DELETION_MODE") continue;
    const resolved = readWorkerEnvValue(key, value);
    if (typeof resolved === "string") {
      target[key] = resolved;
    } else if (resolved) {
      const secret = await resolved;
      if (secret) target[key] = secret;
    }
  }
}

/** Resolves the billing bindings only for the request that uses them. */
async function readWorkerBillingEnv(env: AccountWorkerEnv): Promise<Record<string, string | undefined>> {
  const keys = Object.keys(env).filter((key) => key.startsWith("BILLFN_"));
  return Object.fromEntries(await Promise.all(keys.map(async (key) => [
    key, await readWorkerEnvValue(key, env[key])
  ])));
}

/** Reads plain variables and the Worker bindings approved for Secrets Store resolution. */
function readWorkerEnvValue(key: string, value: unknown): string | Promise<string> | undefined {
  if (typeof value === "string") return value;
  return SECRETS_STORE_ENV_KEYS.has(key) && isSecretsStoreBinding(value) ? value.get() : undefined;
}

function isSecretsStoreBinding(
  value: unknown
): value is CloudflareSecretsStoreBinding {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as CloudflareSecretsStoreBinding).get === "function"
  );
}

function readWorkerColo(request: Request): string | undefined {
  const cf = (
    request as Request & {
      cf?: {
        colo?: unknown;
      };
    }
  ).cf;
  return typeof cf?.colo === "string" ? cf.colo : undefined;
}

function readCloudflareClientIp(request: Request): string | undefined {
  return request.headers.get("cf-connecting-ip")?.trim() || undefined;
}
