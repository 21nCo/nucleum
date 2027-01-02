import { AsyncLocalStorage } from "node:async_hooks";
import { Hono } from "hono";
import { verifyOAuthAccessToken } from "@authfn/oauth-provider";
import {
  wrapWithRowLevelNamespace,
  wrapWithSchema,
  type Adapter,
  type ConditionalKVStoreAdapter,
  type RuntimeStores,
  type TransactionAdapter
} from "@superfunctions/db";
import type { SuperfunctionObservability } from "@superfunctions/observability";
import type {
  AuthFnDeliveryMessageResolver,
  AuthFnDeliveryProvider,
  AuthFnRateLimitConfig,
  AuthFnServer
} from "authfn";
import type {
  AuthFnMultiRegionRegionConfig
} from "@authfn/multi-region";
import { takeCommitEventFence, type RateLimitConfig, type SearchProvider } from "@datafn/server";
import type {
  AuthFnSocialProviderConfig,
  SocialOAuthPluginRuntimeConfig
} from "@authfn/social-oauth";
import type { Logger } from "@logfn/core";
import type { BillFnInstance } from "@billfn/core";
import type { FileFn, FileFnRuntime } from "@filefn/server";
import type { StorageAdapter } from "@superfunctions/storage";
import {
  createAccountAuth,
  type CreateAccountAuthInput
} from "./auth.js";
import { resolveAccountAuthNamespace } from "./auth/constants.js";
import { registerAccountAuthRoutes } from "./auth/routes.js";
import {
  createAccountOtpDeliveryMessage,
  createSendFnDeliveryProvider
} from "./email/sendfn.js";
import {
  createAccountObservability as createObservability,
  type AccountEventSink,
  type AccountObservationEvent
} from "./observability/events.js";
import { sendAccountDebugLog } from "./debug-sink.js";
import { createSyncServer, removeAccountPublicLinks } from "./datafn/server.js";
import { createSyncSearchProvider } from "./datafn/search-provider.js";
import type { KvIdentityCheck, SyncServer } from "./datafn/server.js";
import type { AppScopeWhere } from "./datafn/app-scopes.js";
import { findScopedRows } from "./datafn/scope-reads.js";
import { registerAccountDatafnRoutes } from "./datafn/routes.js";
import {
  createFileDeletionCascade,
  createFileDeletionEvents,
  drainFileDeletionEvents,
  type FileDeletionCascade,
  type FileDeletionRetryResult
} from "./datafn/file-deletions.js";
import {
  createAccountPurges,
  type AccountPurgeRunResult
} from "./datafn/account-purges.js";
import {
  createAccountPlacementDirectory,
  tombstoneAccountIdentityPlacement
} from "./lookup/placements.js";
import { registerAccountCors } from "./http/cors.js";
import { createAccountRequestObservationMiddleware } from "./http/observability.js";
import type { AccountFileProcessing } from "./files/processing.js";
import { createAccountFileFn, createAccountOwnedFiles } from "./files/server.js";
import { registerAccountFileRoutes } from "./files/routes.js";
import { registerAccountBillingRoutes } from "./billing/routes.js";
import {
  createAccountBillFn,
  isAccountBillingEnabled,
  type CreateAccountBillFnInput
} from "./billing/server.js";
import { createSignupBenefits } from "./billing/signup-benefits.js";
import {
  registerDiagnosticsRoutes,
  type AccountExists,
  type DiagnosticReportStore
} from "./support/diagnostics-routes.js";
import { registerInterfaceApiRoutes } from "./api/routes.js";
import { registerInterfaceMcpRoutes } from "./mcp/routes.js";
import { authorizedAppOAuthWrite, type InterfaceApiServices } from "./api/router.js";
import {
  registerInterfaceRouting,
  type AccountInterfaceRouting
} from "./interfaces/routing.js";

/** Required infrastructure dependencies for the account app. */
export type AccountSyncDatabaseProvider =
  | Adapter
  | (() => Adapter | Promise<Adapter>);

export interface AccountInfra {
  database: Adapter;
  syncDatabase: AccountSyncDatabaseProvider;
  stores: RuntimeStores;
  logger: Logger;
  syncSearchProvider?: SearchProvider;
  syncKvIdentity?: KvIdentityCheck;
  files?: AccountFilesInfra;
  billing?: AccountBillingInfra;
  /** Keeps diagnostic reports; without it `/support/diagnostics` answers 503. */
  diagnosticReports?: DiagnosticReportStore;
}

/** Regional database override and runtime settings used only when billing is requested. */
export interface AccountBillingInfra {
  database?: AccountSyncDatabaseProvider;
  env: () => CreateAccountBillFnInput["env"] | Promise<CreateAccountBillFnInput["env"]>;
}

/**
 * FileFn dependencies. `storage` receives the resolved region ID so each
 * region uses its own bucket, and returns null when storage is not configured.
 */
export interface AccountFilesInfra {
  database: AccountSyncDatabaseProvider;
  storage: (regionId: string) => StorageAdapter | null;
  runtime?: FileFnRuntime;
  /**
   * Server processing for the environment's `fileProcessingMode`; undefined
   * (or no provider) leaves processing to the device.
   */
  processing?: () =>
    | AccountFileProcessing
    | undefined
    | Promise<AccountFileProcessing | undefined>;
  /**
   * Secrets for scheduling file deletions as DataFn commit events; undefined
   * (or no provider) keeps the request-time producer.
   */
  commitDeletionSecrets?: () => readonly string[] | undefined;
}

/** Deployment-specific configuration that varies per runtime (node, worker, tests). */
export interface AccountDeployment {
  regionId?: string;
  regions?: AuthFnMultiRegionRegionConfig[];
  regionLookupStore?: ConditionalKVStoreAdapter;
  /** Set when `/mcp` and `/v1` serve only requests the interfaces edge routed here. */
  interfaceRouting?: AccountInterfaceRouting;
  corsOrigins?: string[];
  observability?: SuperfunctionObservability<AccountObservationEvent>;
  resolveClientIp?: AuthFnRateLimitConfig["resolveClientIp"];
  workerColo?: string;
}

/** Pluggable integrations and observability hooks. */
export interface AccountIntegrations {
  delivery?: AuthFnDeliveryProvider;
  deliveryMessage?: AuthFnDeliveryMessageResolver;
  oauthProviders?: Partial<
    Record<"google" | "apple", AuthFnSocialProviderConfig | undefined>
  >;
  oauthPlugin?: Omit<SocialOAuthPluginRuntimeConfig, "providers">;
  oauthProvider?: CreateAccountAuthInput["oauthProvider"];
  /** Supplies TOTP encryption key material through the runtime integration. */
  twoFactorKeyResolver?: CreateAccountAuthInput["twoFactorKeyResolver"];
  authRateLimit?: false | AuthFnRateLimitConfig;
  syncRateLimit?: false | RateLimitConfig;
  eventSink?: AccountEventSink;
}

export interface CreateAccountAppInput {
  infra: AccountInfra;
  deployment?: AccountDeployment;
  integrations?: AccountIntegrations;
}

/** Fully wired account service graph produced by {@link buildAccountServices}. */
export interface AccountServices {
  auth: AuthFnServer;
  getSyncServer: () => Promise<SyncServer>;
  getFileFn: () => Promise<FileFn | null>;
  /** Returns the regional billing service when that runtime supplies it. */
  getBillFn: () => Promise<BillFnInstance | null>;
  /**
   * Retries FileFn deletions still owed for permanently deleted `file`
   * records. DataFn requests already retry them in the background once a
   * minute; a scheduled job may also call this. Without file infrastructure
   * it does nothing.
   */
  retryFileDeletions: (options?: { limit?: number }) => Promise<FileDeletionRetryResult>;
  /** Runs due DataFn file deletion events when commit mode is enabled. */
  drainFileDeletionEvents: () => Promise<void>;
  /**
   * Runs the due purges of deleted accounts in this region: their DataFn
   * data, change log and search entries, their FileFn files and their
   * diagnostic reports. Account deletion records each purge first; the hourly
   * cron calls this.
   */
  runAccountPurges: (options?: { limit?: number }) => Promise<AccountPurgeRunResult>;
  /** Resolves true while AuthFn still holds the account. */
  accountExists: AccountExists;
  /**
   * The search provider the sync server indexes writes with, and the region
   * it tags them with, once `getSyncServer` has created that server; undefined
   * before then or when search is not configured.
   */
  getSyncSearchIndex?: () => { provider: SearchProvider; regionId?: string } | undefined;
  /**
   * Reads one row of a namespace by id from the sync server's database,
   * scoped to that namespace as DataFn scopes its own reads: a single lookup
   * bounded by the id, outside DataFn's authorization, rate limits and
   * response hooks, for callers that already authorized the access.
   */
  readSyncRecord: SyncRecordReader;
  /** Reads the rows of a namespace that match every clause, scoped as readSyncRecord is. */
  findSyncRecords: SyncTransactionReads["find"];
  /**
   * Runs `write` with `check` run inside each sync database transaction the
   * write opens (one for a DataFn transact call), after the transaction's
   * work and before it commits. `check` reads rows through that transaction,
   * scoped as readSyncRecord is; a check that throws rolls the transaction
   * back. `begin` runs the same way before the transaction's work, and may
   * lock the rows that work replaces.
   */
  inSyncWriteTransaction: <T>(
    check: (transaction: SyncTransactionReads) => Promise<void>,
    write: () => Promise<T>,
    begin?: (transaction: SyncTransactionStart) => Promise<void>
  ) => Promise<T>;
  regionId: string;
  corsOrigins: string[];
  observability: SuperfunctionObservability<AccountObservationEvent>;
  infra: AccountInfra;
  deployment: AccountDeployment;
  integrations: AccountIntegrations;
  close(): Promise<void>;
}

/** Reads one row of a namespace by id. */
export type SyncRecordReader = (
  resource: string,
  id: string,
  namespace: string
) => Promise<Record<string, unknown> | null>;

/** Namespace-scoped reads through one sync database transaction. */
export interface SyncTransactionReads {
  read: SyncRecordReader;
  find(
    model: string,
    where: readonly AppScopeWhere[],
    namespace: string
  ): Promise<Record<string, unknown>[]>;
}

/** What a sync write may do in its transaction before the write's own work. */
export interface SyncTransactionStart extends SyncTransactionReads {
  /** Holds one row of a namespace against other writers until the transaction ends. */
  lock(resource: string, id: string, namespace: string): Promise<void>;
}

interface SyncWriteChecks {
  begin?: (transaction: SyncTransactionStart) => Promise<void>;
  check: (transaction: SyncTransactionReads) => Promise<void>;
}

/** The checks of the sync write running in the current async context. */
const syncWriteChecks = new AsyncLocalStorage<SyncWriteChecks>();

/**
 * Reads and row locks scoped to a namespace by the `__ns` column, as DataFn
 * scopes its reads. A lock is an update that changes nothing, as DataFn locks
 * a KV row it merges. It takes DataFn's write fence first, as DataFn's own
 * writes do: the other order deadlocks with them.
 */
function namespacedReads(database: Adapter): SyncTransactionStart {
  const scoped = wrapWithRowLevelNamespace(database, {
    enabled: true,
    columnName: "__ns",
    mandatory: true
  });
  return {
    read: (resource, id, namespace) =>
      scoped.findOne<Record<string, unknown>>({
        model: resource,
        where: [{ field: "id", operator: "eq", value: id }],
        namespace
      }),
    find: (model, where, namespace) => findScopedRows(scoped, model, where, namespace),
    lock: async (resource, id, namespace) => {
      await takeCommitEventFence(database, namespace);
      await scoped.updateMany({
        model: resource,
        where: [{ field: "id", operator: "eq", value: id }],
        data: { id },
        namespace
      });
    }
  };
}

/**
 * The sync database with the current sync write's checks run inside each
 * transaction it opens: `begin` before the transaction's work, `check` after
 * it and before the commit. Only their reads and locks run on the
 * transaction itself, which lacks `transaction()` and `close()`.
 */
export function withSyncWriteChecks(database: Adapter): Adapter {
  return new Proxy(database, {
    get(target, property) {
      if (property !== "transaction") {
        const value: unknown = Reflect.get(target, property, target);
        // Bound to the adapter itself, whose methods may use private state.
        return typeof value === "function" ? value.bind(target) : value;
      }
      return <R>(
        callback: (trx: TransactionAdapter) => Promise<R>,
        options?: Parameters<Adapter["transaction"]>[1]
      ): Promise<R> =>
        target.transaction(async (trx) => {
          const checks = syncWriteChecks.getStore();
          if (!checks) return callback(trx);
          const scoped = namespacedReads(trx as unknown as Adapter);
          await checks.begin?.(scoped);
          const result = await callback(trx);
          await checks.check(scoped);
          return result;
        }, options);
    }
  });
}

/**
 * Resolves the complete account service graph (auth, sync, observability)
 * without registering any HTTP routes. This is the composition root shared by
 * production entrypoints and the test harness.
 */
export function buildAccountServices(
  input: CreateAccountAppInput
): AccountServices {
  const { infra } = input;
  const deployment = input.deployment ?? {};
  const integrations = input.integrations ?? {};
  const corsOrigins = withNativeEmbedOrigins(
    deployment.corsOrigins ?? readCsv(process.env.ACCOUNT_CORS_ORIGINS)
  );
  const observability =
    deployment.observability ??
    createObservability(infra.logger, integrations.eventSink);
  const regionId =
    deployment.regionId ??
    process.env.ACCOUNT_REGION_ID ??
    deployment.regions?.[0]?.regionId ??
    "local";
  const authRateLimit: AuthFnRateLimitConfig =
    integrations.authRateLimit === false
      ? { enabled: false }
      : {
          enabled: true,
          mode: infra.stores.atomicKv
            ? "strict"
            : infra.stores.kv
              ? "best-effort"
              : "local",
          resolveClientIp: deployment.resolveClientIp,
          ...integrations.authRateLimit
        };
  const auth = createAccountAuth({
    regionId,
    database: infra.database,
    stores: infra.stores,
    delivery:
      integrations.delivery ??
      createSendFnDeliveryProvider({
        database: infra.database,
        logger: infra.logger
      }),
    deliveryMessage:
      integrations.deliveryMessage ?? createAccountOtpDeliveryMessage,
    regions: deployment.regions,
    regionLookupStore: deployment.regionLookupStore,
    oauthProviders: integrations.oauthProviders,
    oauthPlugin: integrations.oauthPlugin,
    oauthProvider: integrations.oauthProvider,
    twoFactorKeyResolver: integrations.twoFactorKeyResolver,
    rateLimit: authRateLimit,
    observability,
    grantSignupBenefits: createSignupBenefits({
      getBillFn: () => getBillFn(),
      database: infra.database,
      logger: infra.logger
    }),
    /** An unreadable billing setup counts as on: the mark then waits for a sign-in that can read it. */
    isBillingEnabled: () => getBillFn().then((billing) => billing !== null, () => true),
    hooks: {
      beforeAccountDelete: async (_ctx, deletion) => {
        if (typeof deletion.userId !== "string" || deletion.userId.length === 0) {
          throw new Error("Account deletion has no user id to purge");
        }
        await accountPurges.enqueue(deletion.userId);
      },
      /** A failure is logged and left to the account purge. */
      afterAccountDelete: async (_ctx, deletion) => {
        try {
          await removeAccountPublicLinks({
            database: await resolveSyncDatabase(infra.syncDatabase),
            directory: infra.stores.directory,
            actorId: deletion.userId
          });
        } catch (error) {
          infra.logger.error("nucleus account public link removal failed", { error });
        }
      }
    }
  });
  const accountExists: AccountExists = async (principalId) => {
    const users = wrapWithSchema(infra.database, auth.getSchema());
    const user = await users.findOne({
      model: "users",
      where: [{ field: "id", operator: "eq", value: principalId }],
      namespace: resolveAccountAuthNamespace()
    });
    return user !== null;
  };
  let fileFn: Promise<FileFn | null> | undefined;
  const getFileFn = () => {
    fileFn ??= resolveFileFn(infra, regionId, auth, accountExists).catch((error) => {
      fileFn = undefined;
      throw error;
    });
    return fileFn;
  };
  let billFn: Promise<BillFnInstance | null> | undefined;
  const getBillFn = () => {
    billFn ??= resolveBillFn(infra, regionId, auth).catch((error) => {
      billFn = undefined;
      throw error;
    });
    return billFn;
  };
  const createFileDeletions = (
    syncDatabase: Adapter,
    deletionSecrets?: readonly string[]
  ): FileDeletionCascade | undefined =>
    infra.files
      ? createFileDeletionCascade({
          database: syncDatabase,
          getFileFn,
          drainEvents: deletionSecrets && ((limit) =>
            runFileDeletionEvents(syncDatabase, deletionSecrets, limit)),
          runtime: infra.files.runtime,
          onError: (error, context) => {
            infra.logger.error("nucleus account file deletion failed", {
              error,
              attempts: context.attempts
            });
          }
        })
      : undefined;
  const runFileDeletionEvents = async (database: Adapter, secret: readonly string[], limit?: number) => {
    const result = await drainFileDeletionEvents({ database, secret, getFileFn, limit });
    if (result.claimed || result.rejected || result.stalled) {
      infra.logger.info("nucleus account file deletion events drained", { ...result });
    }
    return result;
  };
  let syncServer: Promise<SyncServer> | undefined;
  let syncSearchProvider: SearchProvider | undefined;
  let readSyncDatabase: SyncTransactionReads | undefined;
  const getSyncServer = () => {
    syncServer ??= resolveSyncDatabase(infra.syncDatabase)
      .then((syncDatabase) => {
        readSyncDatabase = namespacedReads(syncDatabase);
        // Resolved here, as the sync server would, so the v1 API indexes its
        // writes with the same provider instance.
        syncSearchProvider =
          infra.syncSearchProvider ??
          createSyncSearchProvider({ observability, regionId });
        const deletionSecrets = infra.files?.commitDeletionSecrets?.();
        return createSyncServer({
          auth: {
            authenticate: (request) => auth.provider.authenticate(request),
            authorizeMutation: async (request) => authorizedAppOAuthWrite(request) ?? auth.authorizeMutation(request)
          },
          database: withSyncWriteChecks(syncDatabase),
          stores: infra.stores,
          regionId,
          observability,
          searchProvider: syncSearchProvider,
          rateLimit: integrations.syncRateLimit,
          resolveClientIp: deployment.resolveClientIp,
          fileDeletions: createFileDeletions(syncDatabase, deletionSecrets),
          fileDeletionEvents: deletionSecrets && createFileDeletionEvents(deletionSecrets),
          accountExists,
          kvIdentity: infra.syncKvIdentity
        });
      })
      .catch((error) => {
        syncServer = undefined;
        throw error;
      });
    return syncServer;
  };
  const retryFileDeletions = async (
    options?: { limit?: number }
  ): Promise<FileDeletionRetryResult> => {
    const fileDeletions = createFileDeletions(
      await resolveSyncDatabase(infra.syncDatabase)
    );
    return fileDeletions
      ? fileDeletions.retryDue(options)
      : { deleted: 0, kept: 0, retrying: 0 };
  };
  const accountPurges = createAccountPurges({
    database: () => resolveSyncDatabase(infra.syncDatabase),
    accountDatabase: infra.database,
    regionId,
    getSyncServer,
    getFiles: async () =>
      infra.files
        ? {
            fileFn: await getFileFn(),
            owned: createAccountOwnedFiles(
              await resolveSyncDatabase(infra.files.database)
            )
          }
        : null,
    accountExists,
    retireIdentityPlacement: async (principalId) => {
      if (!deployment.regionLookupStore) return;
      await tombstoneAccountIdentityPlacement(
        createAccountPlacementDirectory(deployment.regionLookupStore),
        { userId: principalId, regionId }
      );
    },
    onError: (error, context) => {
      infra.logger.error("nucleus account purge failed", {
        error,
        attempts: context.attempts
      });
    },
    onPendingPublicationWarning: (purgeId) => {
      infra.logger.warn("nucleus account purge still waiting for an expired upload", { purgeId });
    }
  });
  const close = async (): Promise<void> => {
    fileFn = undefined;
    billFn = undefined;
    const current = syncServer;
    syncServer = undefined;
    if (!current) {
      return;
    }
    const server = await current.catch(() => undefined);
    await server?.close();
  };

  return {
    auth,
    getSyncServer,
    getFileFn,
    getBillFn,
    retryFileDeletions,
    drainFileDeletionEvents: async () => {
      const secret = infra.files?.commitDeletionSecrets?.();
      if (secret) await runFileDeletionEvents(await resolveSyncDatabase(infra.syncDatabase), secret);
    },
    runAccountPurges: (options) => accountPurges.runDue(options),
    accountExists,
    getSyncSearchIndex: () =>
      syncSearchProvider
        ? {
            provider: syncSearchProvider,
            // createSyncServer adds DataFn's multi-region plugin, which tags
            // indexed records with this region, only with a directory store.
            regionId: infra.stores.directory ? regionId : undefined
          }
        : undefined,
    readSyncRecord: async (resource, id, namespace) => {
      await getSyncServer();
      if (!readSyncDatabase) throw new Error("Sync database unavailable");
      return readSyncDatabase.read(resource, id, namespace);
    },
    findSyncRecords: async (model, where, namespace) => {
      await getSyncServer();
      if (!readSyncDatabase) throw new Error("Sync database unavailable");
      return readSyncDatabase.find(model, where, namespace);
    },
    inSyncWriteTransaction: (check, write, begin) => syncWriteChecks.run({ begin, check }, write),
    regionId,
    corsOrigins,
    observability,
    infra,
    deployment,
    integrations,
    close
  };
}

/**
 * Registers the production HTTP surface (CORS, latency logging, health,
 * OpenAPI, sync, and auth routes) onto an app for the given services.
 * Diagnostic reports come before latency logging, which must not see them.
 */
export function registerCoreRoutes(app: Hono, services: AccountServices): void {
  const {
    auth,
    getSyncServer,
    getFileFn,
    getBillFn,
    regionId,
    corsOrigins,
    observability
  } = services;
  const { logger } = services.infra;
  const { workerColo } = services.deployment;

  registerAccountCors(app, corsOrigins);

  registerDiagnosticsRoutes({
    app,
    auth,
    store: services.infra.diagnosticReports,
    accountExists: services.accountExists,
    stores: services.infra.stores,
    regionId,
    logger,
    resolveClientIp: services.deployment.resolveClientIp
  });

  app.use(
    "*",
    createAccountRequestObservationMiddleware({
      observability,
      logger,
      regionId,
      workerColo,
      sendDebugLog: sendAccountDebugLog
    })
  );

  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "nucleus-account"
    })
  );

  app.get("/openapi.json", (c) => c.json(auth.openApi?.() ?? {}));

  registerAccountDatafnRoutes({
    app,
    getSyncServer
  });
  registerAccountFileRoutes({ app, getFileFn });
  registerAccountBillingRoutes(app, getBillFn);
  const oauthStore = {
    database: wrapWithSchema(services.infra.database, auth.getSchema()),
    namespace: resolveAccountAuthNamespace()
  };
  const interfaceServices: InterfaceApiServices = {
    authenticate: (request) => auth.provider.authenticate(request),
    verifyOAuthAccess: (token, resource) => verifyOAuthAccessToken(oauthStore, token, { resource }),
    getSyncServer,
    regionId,
    idempotencyStore: services.infra.stores.atomicKv,
    getSearchIndex: () => services.getSyncSearchIndex?.(),
    readStored: services.readSyncRecord,
    findStored: services.findSyncRecords,
    inWriteTransaction: services.inSyncWriteTransaction,
    logError: (message, failure) => logger.error(message, { failure })
  };
  registerInterfaceRouting({
    app,
    routing: services.deployment.interfaceRouting,
    regionId,
    lookupStore: services.deployment.regionLookupStore,
    atomicKv: services.infra.stores.atomicKv,
    observability,
    logError: interfaceServices.logError
  });
  registerInterfaceApiRoutes({ app, services: interfaceServices });
  registerInterfaceMcpRoutes({ app, services: interfaceServices, allowedOrigins: corsOrigins });
  registerAccountAuthRoutes({ app, auth });
}

export function createApp(input: CreateAccountAppInput): Hono {
  const app = new Hono();
  registerCoreRoutes(app, buildAccountServices(input));
  return app;
}

async function resolveFileFn(
  infra: AccountInfra,
  regionId: string,
  auth: AuthFnServer,
  accountExists: AccountExists
): Promise<FileFn | null> {
  const files = infra.files;
  const storage = files?.storage(regionId);
  if (!files || !storage) {
    return null;
  }
  return createAccountFileFn({
    auth,
    accountExists,
    database: await resolveSyncDatabase(files.database),
    storage,
    stores: infra.stores,
    runtime: files.runtime,
    processing: await files.processing?.()
  });
}

async function resolveSyncDatabase(
  provider: AccountSyncDatabaseProvider
): Promise<Adapter> {
  return typeof provider === "function" ? await provider() : provider;
}

/** Resolves optional runtime settings and the regional BillFn database on demand. */
async function resolveBillFn(infra: AccountInfra, regionId: string, auth: AuthFnServer) {
  if (!infra.billing) return null;
  const env = await infra.billing.env();
  if (!isAccountBillingEnabled(env)) return null;
  const database = infra.billing.database
    ? await resolveSyncDatabase(infra.billing.database)
    : infra.database;
  return createAccountBillFn({ auth, env, database, regionId, logger: infra.logger });
}

function withNativeEmbedOrigins(origins: string[]): string[] {
  return Array.from(new Set([...origins, "tauri://localhost"]));
}

function readCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
