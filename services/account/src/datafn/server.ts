import {
  createDatafnPublicLinksPlugin,
  datafnMultiRegionPlugin,
  datafn,
  type DatafnApp,
  type DataFnAction,
  type DatafnPublicLinksPlugin,
  type DatafnPublicLinkPrincipal,
  type DatafnRouteHookInput,
  type RateLimitConfig,
  type DatafnServer,
  type SearchProvider
} from '@datafn/server';
import { AuthFnError, type AuthFnSession } from 'authfn';
import {
  wrapWithRowLevelNamespace,
  type Adapter,
  type RuntimeStores
} from '@superfunctions/db';
import type { SuperfunctionObservability } from '@superfunctions/observability';
import { resolveNucleumDatafnSearchResourceFields } from '@nucleum/schema';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { failureSummary } from '../api/router.js';
import { createSyncSearchProvider } from './search-provider.js';
import { readAccountUserId, resolveAccountUserNamespace } from './namespace.js';
import { readPositiveIntegerEnv } from './env.js';
import {
  createWriteFence,
  writeMutations,
  type CapturedFileDeletions,
  type FileDeletionCascade,
  type FileDeletionEvents
} from './file-deletions.js';
import {
  appKvAuthorization,
  authorizeAppScopes,
  filterScopedResponseBody,
  hasFullAppAccess,
  kvFreeSearchPlugin,
  resolveAppScopeAccess,
  type AppScopeStore
} from './app-scopes.js';
import { findScopedRows } from './scope-reads.js';

const DEFAULT_LEGACY_RECEIPT_CUTOFF = '2027-01-15T00:00:00Z';

export {
  resolveAccountUserNamespace,
  resolveAccountUserPrincipal
} from './namespace.js';

export interface SyncContext {
  request: Request;
  session: AuthFnSession | null;
  publicLink: DatafnPublicLinkPrincipal | null;
  regionId?: string;
  /** Rechecks a trusted in-process caller when DataFn authorizes its query. */
  authorizeQuery?: () => Promise<boolean>;
  /**
   * The request presented a credential AuthFn refused (a revoked, expired or
   * malformed bearer token). It runs unauthenticated and its denial is
   * answered 401 rather than 403.
   */
  credentialRejected?: boolean;
}

export interface SyncAuthProvider {
  authenticate(request: Request): Promise<AuthFnSession | null> | AuthFnSession | null;
  authorizeMutation(request: Request): Promise<AuthFnSession>;
}

export type SyncClientIpResolver = (
  request: Request
) => string | undefined | Promise<string | undefined>;

export interface CreateSyncServerInput {
  auth: SyncAuthProvider;
  database: Adapter;
  stores?: RuntimeStores;
  rateLimit?: false | RateLimitConfig<SyncContext>;
  /**
   * Trusted client IP for a request, used as the rate-limit key for requests
   * with neither a session nor a public link. Without it they share one
   * `anonymous` bucket.
   */
  resolveClientIp?: SyncClientIpResolver;
  regionId?: string;
  observability?: SuperfunctionObservability;
  searchProvider?: SearchProvider;
  /**
   * Deletes the FileFn file behind each `file` record a write by a session
   * holding every app scope permanently deletes, and retries owed deletions
   * after authenticated requests. Omitted, records are deleted without
   * touching FileFn.
   */
  fileDeletions?: FileDeletionCascade;
  /**
   * Schedules those deletions as DataFn commit events instead. `fileDeletions`
   * then captures nothing and only retries the rows it already holds. Without
   * it DataFn still takes its write fence, but stores no events.
   */
  fileDeletionEvents?: FileDeletionEvents;
  /** Looks up the owner account of a public link. */
  accountExists?: (actorId: string) => Promise<boolean>;
  /** Reuses a passed KV identity check between servers on one unchanged database. */
  kvIdentity?: KvIdentityCheck;
}

/** Records that a database passed the KV identity check. */
export interface KvIdentityCheck {
  verified?: true;
}

/**
 * Ties link resolution to the owner account. The plugin's own `resolve` is
 * replaced because its resolve route calls it too.
 */
function requireLinkOwner(
  publicLinks: DatafnPublicLinksPlugin<AuthFnSession>,
  accountExists: (actorId: string) => Promise<boolean>
): void {
  const resolve = publicLinks.resolve.bind(publicLinks);
  publicLinks.resolve = async (database, token) => {
    const link = await resolve(database, token);
    if (!link) return null;
    const ownerId = readAccountUserId(link.namespace);
    return ownerId && await accountExists(ownerId) ? link : null;
  };
}

/**
 * Removes every public link of a deleted account, and its directory entry,
 * from the regional sync database.
 */
export async function removeAccountPublicLinks(input: {
  database: Adapter;
  directory?: RuntimeStores['directory'];
  actorId: string;
}): Promise<void> {
  const publicLinks = createDatafnPublicLinksPlugin<AuthFnSession>({
    getOwnerActorId: (session) => session.actorId,
    getOwnerNamespace: (actorId) => resolveAccountUserNamespace(actorId),
    directory: input.directory
  });
  await publicLinks.eraseNamespace?.({
    database: scopeByNamespace(input.database),
    namespace: resolveAccountUserNamespace(input.actorId)
  });
}

function scopeByNamespace(database: Adapter): Adapter {
  return wrapWithRowLevelNamespace(database, {
    enabled: true,
    columnName: '__ns',
    mandatory: true
  });
}

export type SyncServer = DatafnServer<SyncContext>;

/**
 * Sync app declaration with public-link plugin access.
 */
export interface SyncApp extends DatafnApp {
  publicLinks: DatafnPublicLinksPlugin<AuthFnSession>;
}

/**
 * Declares the account-service sync app for codegen and runtime use.
 */
export function sync(): SyncApp {
  const publicLinks = createDatafnPublicLinksPlugin<AuthFnSession>({
    getOwnerActorId: (session) => session.actorId,
    getOwnerNamespace: (actorId) => resolveAccountUserNamespace(actorId)
  });
  return Object.assign(datafn({
    schema: nucleumDatafnSchema,
    plugins: [publicLinks]
  }), { publicLinks });
}

export const syncApp = sync();

export async function createSyncServer(
  input: CreateSyncServerInput
): Promise<SyncServer> {
  const app = syncApp;
  const runtimePublicLinks = createDatafnPublicLinksPlugin<AuthFnSession>({
    authenticateOwner: async (request) => {
      const session = await authorizeMutationRequest(input.auth, request);
      return session && isUnscopedUserSession(session) ? session : null;
    },
    getOwnerActorId: (session) => session.actorId,
    getOwnerNamespace: (actorId) => resolveAccountUserNamespace(actorId),
    directory: input.stores?.directory,
    resourceRegion: input.regionId ?? process.env.ACCOUNT_REGION_ID
  });
  if (input.accountExists) requireLinkOwner(runtimePublicLinks, input.accountExists);
  const searchProvider = input.searchProvider ?? createSyncSearchProvider({
    observability: input.observability,
    regionId: input.regionId ?? process.env.ACCOUNT_REGION_ID
  });
  const runtimePlugins = [
    runtimePublicLinks,
    kvFreeSearchPlugin(
      searchProvider && Object.keys(resolveNucleumDatafnSearchResourceFields())
    ),
    ...(input.stores?.directory && (input.regionId ?? process.env.ACCOUNT_REGION_ID)
      ? [
          datafnMultiRegionPlugin({
            regionId: input.regionId ?? process.env.ACCOUNT_REGION_ID ?? 'default',
            directory: input.stores.directory
          })
        ]
      : []),
    input.fileDeletionEvents?.plugin ?? createWriteFence()
  ];
  const publicLinks = runtimePublicLinks;
  const scopedDatabase = scopeByNamespace(input.database);
  const scopeStore = (session: AuthFnSession): AppScopeStore => {
    const namespace = resolveAccountUserNamespace(session.actorId);
    return { findMany: (model, where) => findScopedRows(scopedDatabase, model, where, namespace) };
  };
  const regionHeader = input.regionId ?? process.env.ACCOUNT_REGION_ID;
  const legacyReceiptTransitionUntil =
    process.env.DATAFN_LEGACY_RECEIPT_TRANSITION_UNTIL?.trim() || DEFAULT_LEGACY_RECEIPT_CUTOFF;
  const capturedFileDeletions = new WeakMap<object, CapturedFileDeletions>();
  const settleFileDeletions = async (
    hook: DatafnRouteHookInput<SyncContext>
  ): Promise<Response> => {
    if (!input.fileDeletions) return hook.response;
    const captured = capturedFileDeletions.get(hook.context);
    if (captured) {
      capturedFileDeletions.delete(hook.context);
      const body: unknown = captured.requested.length > 0
        ? await hook.response.clone().json().catch(() => undefined)
        : undefined;
      await input.fileDeletions.settle(captured, body);
    }
    if (hook.context.session) input.fileDeletions.sweep();
    return hook.response;
  };
  /** Indexes what a stored transaction changed, which DataFn does for single writes only. The v1 API, in process, does it itself. */
  const indexTransaction = async (hook: DatafnRouteHookInput<SyncContext>): Promise<Response> => {
    const { action, context, payload, request, response } = hook;
    if (!searchProvider || action !== 'transact' || new URL(request.url).hostname === 'datafn.internal') return response;
    try {
      const body = await response.clone().json() as { result?: { ok?: boolean } } | null;
      if (body?.result?.ok !== true) return response;
      const namespace = context.publicLink?.namespace ?? resolveAccountUserNamespace(requireActorId(context));
      const scope = { __ns: namespace, ...(input.stores?.directory && regionHeader ? { __region: regionHeader } : {}) };
      const changes = writeMutations(action, payload).map(({ mutation }) => mutation as { resource: string; id: string; operation: string });
      for (const resource of new Set(changes.map((change) => change.resource))) {
        const ids = [...new Set(changes.filter((change) => change.resource === resource).map(({ id }) => id))];
        const rows = await findScopedRows(scopedDatabase, resource, [{ field: 'id', operator: 'in', value: ids }], namespace);
        const isGone = (id: string) => !rows.some((row) => row.id === id) &&
          changes.some((change) => change.id === id && change.resource === resource && change.operation === 'delete');
        const gone = ids.filter(isGone).map((id) => ({ id, ...scope }));
        if (rows.length > 0) await searchProvider.updateIndices({ resource, records: rows.map((row) => ({ ...row, ...scope })), operation: 'upsert' });
        if (gone.length > 0) await searchProvider.updateIndices({ resource, records: gone, operation: 'delete' });
      }
    } catch (error) {
      input.observability?.logger?.error?.('Search index update failed; the transaction stands', { failure: failureSummary(error) });
    }
    return response;
  };
  const server = await app.createServer<SyncContext>({
    database: input.fileDeletionEvents?.observe(input.database) ?? input.database,
    databaseSupportsExactKvIds: await attestExactKvIds(input.database, input.kvIdentity),
    idempotency: { legacyTransition: { until: legacyReceiptTransitionUntil } },
    stores: input.stores,
    plugins: runtimePlugins,
    searchProvider,
    allowUnknownResources: false,
    context: async (request) => {
      const publicLinkToken = publicLinks.readToken(request);
      const publicLink = publicLinkToken
        ? await publicLinks.resolve(input.database, publicLinkToken)
        : null;
      const authentication = publicLinkToken
        ? { session: null, credentialRejected: false }
        : await authenticateSyncRequest(input.auth, request);
      return {
        request,
        ...authentication,
        publicLink,
        regionId: input.regionId ?? process.env.ACCOUNT_REGION_ID
      };
    },
    authorize: async (ctx, action, payload) => {
      if (ctx.session) {
        if (ctx.session.actorType !== 'user') return false;
        const access = resolveAppScopeAccess(ctx.session);
        const apiKey = ctx.session.type === 'api-key';
        if (!hasFullAppAccess(access)) {
          const allowed = await authorizeAppScopes({
            access,
            action,
            payload,
            schema: nucleumDatafnSchema,
            store: scopeStore(ctx.session),
            delegateKv: apiKey
          });
          if (!allowed) return false;
        }
        const authorization = apiKey
          ? appKvAuthorization(access, action, payload, nucleumDatafnSchema)
          : true;
        if (authorization && action === 'query' && ctx.authorizeQuery && !(await ctx.authorizeQuery())) return false;
        if (!authorization || !MUTATING_DATAFN_ACTIONS.has(action)) return authorization;
        if (!isForSignedInAccount(ctx)) return false;
        if (!(await authorizeMutationRequest(input.auth, ctx.request))) return false;
        const fullAccess = hasFullAppAccess(access);
        if (input.fileDeletionEvents) {
          input.fileDeletionEvents.authorize({
            action,
            payload,
            namespace: resolveAccountUserNamespace(ctx.session.actorId),
            principalId: fullAccess ? ctx.session.actorId : null
          });
        } else if (input.fileDeletions && fullAccess) {
          const captured = await input.fileDeletions.capture(
            action, payload, ctx.session.actorId
          );
          if (captured) capturedFileDeletions.set(ctx, captured);
        }
        return authorization;
      }
      if (!ctx.publicLink) return false;
      if (!MUTATING_DATAFN_ACTIONS.has(action)) return true;
      if (!isForSignedInAccount(ctx)) return false;
      const { namespace } = ctx.publicLink;
      input.fileDeletionEvents?.authorize({ action, payload, namespace, principalId: null });
      return true;
    },
    namespaceProvider: {
      getNamespace: (ctx) => {
        if (ctx.publicLink) {
          return ctx.publicLink.namespace;
        }
        const actorId = requireActorId(ctx);
        return resolveAccountUserNamespace(actorId);
      },
      getActorId: (ctx) => ctx.publicLink?.actorId ?? requireActorId(ctx)
    },
    limits: {
      maxTransactSteps: 500,
      maxPayloadBytes:
        readPositiveIntegerEnv('DATAFN_MAX_PAYLOAD_BYTES') ?? 5_242_880
    },
    rateLimit: input.rateLimit === false
      ? undefined
      : {
          keyExtractor: (ctx: SyncContext) =>
            resolveSyncRateLimitKey(ctx, input.resolveClientIp),
          ...(input.rateLimit ?? createDefaultRateLimit(input.stores))
        },
    routeHooks: {
      afterResponse: [
        answerRejectedCredential,
        answerOtherAccount,
        settleFileDeletions,
        indexTransaction,
        async ({ response }) => {
          await input.fileDeletionEvents?.settle(input.database, response);
          return response;
        },
        (hook) => filterScopedResponse(hook, scopeStore)
      ],
      ...(regionHeader ? { headers: { 'x-datafn-region': regionHeader } } : {})
    },
    observability: input.observability
  });
  return input.fileDeletionEvents
    ? trackFileDeletions(server, input.fileDeletionEvents)
    : server;
}

/** Runs every HTTP and in-process write of `server` as a tracked request. */
function trackFileDeletions(server: SyncServer, events: FileDeletionEvents): SyncServer {
  const handle = (request: Request) => events.track(() => server.router.handle(request));
  return {
    ...server,
    router: { ...server.router, handle, handler: handle },
    executor: {
      ...server.executor,
      mutate: <TResult>(payload: unknown, context?: SyncContext) =>
        events.track(() => server.executor.mutate<TResult>(payload, context)),
      transact: <TResult>(payload: unknown, context?: SyncContext) =>
        events.track(() => server.executor.transact<TResult>(payload, context))
    }
  };
}

/** Checks the KV and change identity columns before enabling scoped writes and sync. */
async function attestExactKvIds(
  database: Adapter,
  check: KvIdentityCheck = {}
): Promise<true | undefined> {
  if (check.verified) return true;
  if (database.id === 'memory') return true;
  const sql = database.rawSql;
  if (database.id !== 'drizzle' || sql?.dialect !== 'postgres') return undefined;
  const [row] = await sql.query(`
    SELECT count(*)::int AS verified
    FROM pg_attribute AS a
    JOIN pg_collation AS c ON c.oid = a.attcollation
    WHERE ((a.attrelid = to_regclass('kv') AND a.attname = 'id')
        OR (a.attrelid = to_regclass('__datafn_changes') AND a.attname = 'record_id'))
      AND a.atttypid = 'text'::regtype AND c.collisdeterministic
  `);
  if (row?.verified === 2) check.verified = true;
  return check.verified;
}

/**
 * Rate-limit bucket for a DataFn request. A public-link request counts against
 * its link, not the link owner's namespace, so link traffic cannot lock the
 * owner out. A signed-in request counts against the user's namespace, and a
 * request with neither counts against the client IP when it is known.
 */
export async function resolveSyncRateLimitKey(
  ctx: SyncContext,
  resolveClientIp?: SyncClientIpResolver
): Promise<string> {
  if (ctx.publicLink) {
    return `public_link:${ctx.publicLink.linkId}`;
  }
  const actorId = ctx.session?.actorId;
  if (actorId) {
    return resolveAccountUserNamespace(actorId);
  }
  const clientIp = (await resolveClientIp?.(ctx.request))?.trim();
  return clientIp ? `ip:${clientIp}` : 'anonymous';
}

function createDefaultRateLimit(
  stores: RuntimeStores | undefined
): RateLimitConfig<SyncContext> {
  const cloneMaxRequests =
    readPositiveIntegerEnv('DATAFN_RATE_LIMIT_CLONE_MAX_REQUESTS') ?? 20;
  const cloneWindowSeconds =
    readPositiveIntegerEnv('DATAFN_RATE_LIMIT_CLONE_WINDOW_SECONDS') ?? 60;

  return {
    enabled: true,
    mode: stores?.atomicKv ? 'strict' : stores?.kv ? 'best-effort' : 'local',
    maxRequests: 120,
    windowSeconds: 60,
    endpoints: {
      query: { maxRequests: 120, windowSeconds: 60 },
      search: { maxRequests: 60, windowSeconds: 60 },
      mutation: { maxRequests: 60, windowSeconds: 60 },
      transact: { maxRequests: 30, windowSeconds: 60 },
      push: { maxRequests: 60, windowSeconds: 60 },
      pull: { maxRequests: 120, windowSeconds: 60 },
      clone: {
        maxRequests: cloneMaxRequests,
        windowSeconds: cloneWindowSeconds
      },
      reconcile: { maxRequests: 60, windowSeconds: 60 },
      seed: { maxRequests: 10, windowSeconds: 60 }
    }
  };
}

export default syncApp;

function requireActorId(ctx: SyncContext): string {
  const actorId = ctx.session?.actorId;
  if (!actorId) {
    throw new Error('AuthFn session actor is required');
  }
  return actorId;
}

const MUTATING_DATAFN_ACTIONS = new Set<DataFnAction>([
  'mutation',
  'transact',
  'seed',
  'push',
  'reconcile'
]);

/**
 * Whether the request carries no `x-nucleum-account` header, or carries the
 * DataFn namespace of the signed-in account in it.
 */
function isForSignedInAccount({ request, session }: SyncContext): boolean {
  const account = request.headers.get('x-nucleum-account');
  return account === null ||
    (session !== null && account === resolveAccountUserNamespace(session.actorId));
}

/** Names the reason when a changing request is refused for the account it carries. */
function answerOtherAccount(hook: DatafnRouteHookInput<SyncContext>): Response {
  if (
    !hook.context.session ||
    hook.response.status !== 403 ||
    !MUTATING_DATAFN_ACTIONS.has(hook.action) ||
    isForSignedInAccount(hook.context)
  ) return hook.response;
  const headers = new Headers(hook.response.headers);
  headers.delete('content-length');
  return Response.json({
    ok: false,
    error: { code: 'ACCOUNT_MISMATCH', message: 'The request carries another account', details: { path: '$' } }
  }, { status: 403, headers });
}

/**
 * Authenticates a DataFn request without letting an AuthFn refusal escape as a
 * 500. A 401 AuthFnError (a revoked key) or a `Bearer` or `Api-Key`
 * credential that resolves no session (an expired or malformed one) leaves the
 * request unauthenticated and marks its credential rejected; a 403 AuthFnError leaves it unauthenticated,
 * so DataFn answers 403. Any other error propagates.
 *
 * Keep this mapping until the DataFn release carrying DATA-101 is adopted
 * in TIDY-592.
 */
async function authenticateSyncRequest(
  auth: SyncAuthProvider,
  request: Request
): Promise<{ session: AuthFnSession | null; credentialRejected: boolean }> {
  try {
    const session = await auth.authenticate(request);
    return {
      session,
      credentialRejected: !session && readCredentialScheme(request) !== null
    };
  } catch (error) {
    if (!(error instanceof AuthFnError) || (error.status !== 401 && error.status !== 403)) {
      throw error;
    }
    return { session: null, credentialRejected: error.status === 401 };
  }
}

/**
 * Names the AuthFn scheme of the request's `Authorization` credential, or null
 * when it carries none AuthFn reads.
 */
function readCredentialScheme(request: Request): 'Bearer' | 'Api-Key' | null {
  const authorization = request.headers.get('authorization')?.trim() ?? '';
  if (/^bearer(\s|$)/i.test(authorization)) return 'Bearer';
  if (/^api-key(\s|$)/i.test(authorization)) return 'Api-Key';
  return null;
}

/**
 * Answers DataFn's denial of a request whose credential AuthFn refused with
 * 401 and the body DataFn's public-link routes give an unauthenticated
 * caller, never the AuthFn message. The challenge carries the RFC 6750
 * `invalid_token` error only for a `Bearer` credential; any other scheme gets a
 * plain challenge for that scheme.
 */
function answerRejectedCredential(
  hook: DatafnRouteHookInput<SyncContext>
): Response {
  if (!hook.context.credentialRejected || hook.response.status !== 403) {
    return hook.response;
  }
  const headers = new Headers(hook.response.headers);
  headers.delete('content-length');
  headers.set('content-type', 'application/json');
  const scheme = readCredentialScheme(hook.request) ?? 'Bearer';
  headers.set('www-authenticate', scheme === 'Bearer' ? 'Bearer error="invalid_token"' : scheme);
  return new Response(JSON.stringify({
    ok: false,
    error: { code: 'FORBIDDEN', message: 'Authenticated session is required' }
  }), { status: 401, headers });
}

async function authorizeMutationRequest(
  auth: SyncAuthProvider,
  request: Request
): Promise<AuthFnSession | null> {
  try {
    return await auth.authorizeMutation(request);
  } catch {
    return null;
  }
}

/**
 * Share-link management acts on any record in the namespace, so only user
 * sessions that hold every app scope may create or revoke links.
 */
function isUnscopedUserSession(session: AuthFnSession): boolean {
  return session.actorType === 'user' &&
    hasFullAppAccess(resolveAppScopeAccess(session));
}

/**
 * Filters DataFn query and transact responses for an app-scoped session:
 * strips space items outside its read grant and drops view and link tag rows
 * it may not read. Other responses pass through unchanged.
 */
async function filterScopedResponse(
  hook: DatafnRouteHookInput<SyncContext>,
  scopeStore: (session: AuthFnSession) => AppScopeStore
): Promise<Response> {
  const session = hook.context.session;
  if (!session || (hook.action !== 'query' && hook.action !== 'transact')) {
    return hook.response;
  }
  const grant = resolveAppScopeAccess(session).read;
  if (grant === 'all' || !hook.response.ok) return hook.response;
  const body: unknown = await hook.response.clone().json().catch(() => undefined);
  if (body === undefined) return hook.response;
  const filtered = await filterScopedResponseBody(
    hook.action, hook.payload, body, grant, scopeStore(session), nucleumDatafnSchema
  );
  if (filtered === body) return hook.response;
  const headers = new Headers(hook.response.headers);
  headers.delete('content-length');
  return new Response(JSON.stringify(filtered), {
    status: hook.response.status,
    statusText: hook.response.statusText,
    headers
  });
}
