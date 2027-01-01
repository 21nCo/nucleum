import { createRouter, type Route, type RouteContext, type Router } from '@superfunctions/http';
import { DatafnExecutorError, type DatafnExecutor, type SearchProvider } from '@datafn/server';
import { kvId, stripNullsForNonNullableFields, type DatafnResourceSchema } from '@datafn/core';
import { AuthFnError, type AuthFnSession } from 'authfn';
import type { OAuthAccessTokenInfo } from '@authfn/oauth-provider';
import { readBearerToken } from '@mcpfn/auth';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import { createRequestIdempotency, type IdempotencyRecord, type IdempotencyStore } from '@apifn/core';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import {
  interfaceContract,
  interfaceReadOnlyStates,
  interfaceResources,
  resolveInterfaceResources,
  resolveInterfaceRowStates,
  resolveInterfaceSharedFilter,
  resolveInterfaceUpdatePolicy,
  resolveInterfaceVisibleTypes,
  type InterfaceApp,
  type InterfaceExposedResource,
  type InterfaceReadOnlyState,
  type InterfaceResourceContract,
  type InterfaceUpdatePolicyResult
} from '@nucleum/schema/interfaces';
import type { SyncContext, SyncServer } from '../datafn/server.js';
import {
  filterScopedResponseBody,
  resolveAppScopeAccess,
  type AppGrant,
  type AppScopeWhere
} from '../datafn/app-scopes.js';
import { resolveAccountUserNamespace } from '../datafn/namespace.js';
import { appOAuthResource } from '../oauth/provider.js';
import { MAX_BODY_BYTES } from './limits.js';
import { ApiProblem, parameterProblem, problemSchema, validationProblem } from './problem.js';
import {
  parseFilterValue,
  recordSchema,
  resolveApiField,
  resourceSegment,
  resourceTitle,
  validateWriteBody,
  writeSchema,
  type ApiField,
  type JsonSchema
} from './resources.js';

/** Reads one stored row of a namespace by id. */
export type StoredReader = (resource: string, id: string, namespace: string) => Promise<Row | null>;

/** Namespace-scoped reads through a write's database transaction. */
export interface StoredTransaction {
  read: StoredReader;
  /** The rows of a namespace that match every clause. */
  find(model: string, where: readonly AppScopeWhere[], namespace: string): Promise<Row[]>;
}

/** What a write may do in its database transaction before its mutations run. */
export interface StartingTransaction extends StoredTransaction {
  /** Holds one row of a namespace against other writers until the transaction ends. */
  lock(resource: string, id: string, namespace: string): Promise<void>;
}

/** What a router needs to serve requests. Without it the router only describes the API. */
export interface InterfaceApiServices {
  authenticate(request: Request): Promise<AuthFnSession | null> | AuthFnSession | null;
  verifyOAuthAccess?(token: string, resource: string): Promise<OAuthAccessTokenInfo | null>;
  getSyncServer(): Promise<SyncServer>;
  regionId?: string;
  /**
   * Remembers which body each `Idempotency-Key` was first sent with, so the
   * same key with another body is refused. Without it a reused key with
   * another body still never replays: creates are refused and updates apply.
   * Claims are written only through its atomic `compareAndSet`.
   */
  idempotencyStore?: ConditionalKVStoreAdapter;
  /**
   * The search provider the sync server indexes its mutations with, and the
   * region DataFn tags indexed records with (when it runs multi-region). A v1
   * write runs in one DataFn transact call, which does not index, so the API
   * indexes the record each write commits the same way.
   */
  getSearchIndex?(): { provider: Pick<SearchProvider, 'updateIndices'>; regionId?: string } | undefined;
  /**
   * Reads one stored row of a namespace by id from the sync database: a
   * single lookup bounded by the id, outside DataFn's rate limits. The API
   * reads the namespace's end-to-end encryption setting with it, which
   * app-scoped tokens may not read through DataFn, before a write starts.
   */
  readStored(resource: string, id: string, namespace: string): Promise<Row | null>;
  /**
   * Reads the stored rows of a namespace that match every clause, as
   * `readStored` reads one: the lookups that decide which of a space's
   * items an app-scoped token may see.
   */
  findStored: StoredTransaction['find'];
  /**
   * Runs `write`, one DataFn transact call, with `check` run inside its
   * database transaction after the mutation and before the commit. `check`
   * reads stored rows through that transaction, scoped as `readStored` is
   * outside it; a check that throws rolls the write back. `begin` runs the
   * same way before the mutations.
   */
  inWriteTransaction<T>(
    check: (transaction: StoredTransaction) => Promise<void>,
    write: () => Promise<T>,
    begin?: (transaction: StartingTransaction) => Promise<void>
  ): Promise<T>;
  /**
   * Records failures the API answers with a 500. It receives only a
   * failure's class, code and status, never its message, which can quote
   * stored content.
   */
  logError?(message: string, failure: FailureSummary): void;
}

/** What the API logs about a failure. */
export interface FailureSummary {
  name?: string;
  code?: string;
  status?: number;
}

export type Access = 'read' | 'write';
type Row = Record<string, unknown>;

interface Caller {
  executor: DatafnExecutor<SyncContext>;
  context: SyncContext;
  /** The account the token belongs to. */
  actorId: string;
  services: InterfaceApiServices;
}

interface QueryResult {
  data: Row[];
  nextCursor?: Row | null;
}

interface MutationResult {
  ok: boolean;
  affectedIds?: string[];
  errors?: { code?: string; message?: string; path?: string }[];
  deduped?: boolean;
  /** Set by DataFn on a step that succeeded before a later step of its transact call failed. */
  rolledBack?: boolean;
}

interface SearchHit {
  resource: string;
  id: string;
  score: number;
  data?: Row;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;
/** How long a key stays bound to its body after a request claims it. */
const IDEMPOTENCY_RETENTION_MS = 86_400_000;
/**
 * How long a claim holder owns its key: longer than any v1 write runs, so
 * only a lost process (or a write far past every request limit) outlives it.
 * Another request then sees the key lapsed, never free.
 */
const IDEMPOTENCY_LEASE_MS = 60_000;
/** Where ApiFn's claim records live in the idempotency store. */
const CLAIM_PREFIX = 'v1-idempotency-claim:';
/**
 * Where claims written before ApiFn's protocol live. They are read until the
 * last of them expires (within 24 hours of the switch) and never written.
 */
const LEGACY_CLAIM_PREFIX = 'v1-idempotency:';
/**
 * DataFn query metadata that keeps archived records, and records under an
 * archived ancestor, in a read. Trashed records stay hidden.
 */
const INCLUDE_INACTIVE = { includeArchived: true, includeAncestorInactive: true } as const;
/** The DataFn KV row (`kv:` and the key) holding a namespace's end-to-end encryption settings. */
const E2EE_SETTINGS_ID = 'kv:nucleum:e2ee';

/**
 * Builds one app's versioned REST router: list, get, create and update for
 * each resource its interface contract exposes, and search. Requests go
 * through the DataFn executor as the caller's token narrowed to this app's
 * scopes, so DataFn's app-scope authorization filters shared resources.
 */
export function createInterfaceApiRouter(
  app: InterfaceApp,
  services?: InterfaceApiServices
): Router {
  const routes: Route[] = [];
  for (const contract of resolveInterfaceResources(app)) {
    routes.push(...resourceRoutes(app, contract, services));
  }
  routes.push(searchRoute(app, services));
  return createRouter({
    routes,
    maxBodyBytes: MAX_BODY_BYTES,
    onError: (error) => toProblem(error, services).toResponse()
  });
}

function resourceRoutes(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  services: InterfaceApiServices | undefined
): Route[] {
  const collectionPath = `${interfaceContract[app].restPath}/${resourceSegment(contract.resource)}`;
  const itemPath = `${collectionPath}/:id`;
  const name = resourceTitle(contract.resource);
  const shared = resolveInterfaceSharedFilter(app, contract.resource as InterfaceExposedResource);
  const paged = shared?.paged !== false;
  const record = recordSchema(contract);
  const tags = [resourceSegment(contract.resource)];
  const scope = (access: Access) =>
    `${interfaceContract[app].scopes[access]}${app === 'nucleum' ? '' : ' (or nucleum)'}`;
  const routes: Route[] = [
    {
      method: 'GET',
      path: collectionPath,
      handler: serve(app, 'read', services, (caller, ctx) => listRecords(app, contract, caller, ctx)),
      meta: {
        operationId: `list${resourceTitle(resourceSegment(contract.resource).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()))}`,
        summary: `List ${tags[0]}`,
        description: `${contract.description} Requires ${scope('read')}. ` + (paged
          ? 'Pages are ordered by `sort` and continue with `cursor`.'
          : 'Rows are filtered to this app after the query runs, so the list is not paged.') +
          inactiveListNote(contract),
        tags,
        query: listParameters(app, contract, paged),
        responses: {
          200: {
            description: 'The page of records.',
            schema: {
              title: `${name}Page`,
              type: 'object',
              required: ['data', 'nextCursor'],
              properties: {
                data: { type: 'array', items: record },
                nextCursor: { type: ['string', 'null'] }
              }
            }
          },
          ...errorResponses(400, 401, 403, 429)
        }
      }
    },
    {
      method: 'GET',
      path: itemPath,
      handler: serve(app, 'read', services, async (caller, ctx) =>
        Response.json(await getRecord(app, contract, caller, ctx.params.id))),
      meta: {
        operationId: `get${name}`,
        summary: `Get one ${contract.resource}`,
        description: `Requires ${scope('read')}.`,
        tags,
        responses: { 200: { description: 'The record.', schema: record }, ...errorResponses(400, 401, 403, 404, 429) }
      }
    }
  ];
  if (contract.create) {
    routes.push({
      method: 'POST',
      path: collectionPath,
      handler: serve(app, 'write', services, (caller, ctx, request) =>
        createRecord(app, contract, caller, ctx, request, collectionPath)),
      meta: {
        operationId: `create${name}`,
        summary: `Create a ${contract.resource}`,
        description: `Requires ${scope('write')}. ${idempotencyNote}`,
        tags,
        headers: idempotencyHeader,
        body: writeSchema(contract, 'create', sharedFieldConstraint(app, contract)),
        responses: {
          201: {
            description: 'The created record.',
            schema: record,
            headers: { Location: locationHeader, 'Idempotent-Replayed': replayedHeader }
          },
          ...errorResponses(400, 401, 403, 405, 409, 413, 422, 429)
        }
      }
    });
  }
  if (contract.update) {
    routes.push({
      method: 'PATCH',
      path: itemPath,
      handler: serve(app, 'write', services, (caller, ctx, request) =>
        updateRecord(app, contract, caller, ctx, request)),
      meta: {
        operationId: `update${name}`,
        summary: `Update a ${contract.resource}`,
        description: `Sets only the fields in the body. Requires ${scope('write')}. ${updateRaceNote} ${idempotencyNote}`,
        tags,
        headers: idempotencyHeader,
        body: writeSchema(contract, 'update'),
        responses: {
          200: { description: 'The updated record.', schema: record, headers: { 'Idempotent-Replayed': replayedHeader } },
          ...errorResponses(400, 401, 403, 404, 405, 409, 413, 422, 429)
        }
      }
    });
  }
  return routes;
}

/** How a list treats archived records, for resources that can be archived. */
function inactiveListNote(contract: InterfaceResourceContract): string {
  if (!contract.filters.includes('isArchived')) return '';
  const archived = ' Archived records are left out unless `isArchived=true` is given, which lists the records that are archived themselves.';
  if (!inheritsInactive(contract.resource)) return archived;
  return `${archived} A record under an archived or trashed parent that is not archived itself is left out unless ` +
    '`includeInactiveAncestors=true` is given.';
}

/** The list parameter that keeps records under an archived or trashed ancestor, on resources whose records inherit it. */
const INACTIVE_ANCESTORS_PARAMETER = 'includeInactiveAncestors';

function offersInactiveAncestors(contract: InterfaceResourceContract): boolean {
  return contract.filters.includes('isArchived') && inheritsInactive(contract.resource);
}

/** Whether a resource's records turn inactive with an archived ancestor. */
function inheritsInactive(resource: string): boolean {
  const relations = nucleumDatafnSchema.relations as readonly RelationDeclaration[] | undefined;
  return (relations ?? []).some((relation) => relation.inheritsInactive === true &&
    endpoints(relation.type === 'many-one' ? relation.from : relation.to).includes(resource));
}

interface RelationDeclaration {
  from: string | readonly string[];
  to: string | readonly string[];
  type: string;
  fkField?: string;
  inheritsInactive?: boolean;
}

function endpoints(endpoint: string | readonly string[]): readonly string[] {
  return typeof endpoint === 'string' ? [endpoint] : endpoint;
}

const idempotencyNote =
  'Repeating the request with the same `Idempotency-Key` and body does not write again: it answers with the ' +
  'record\'s current state and `Idempotent-Replayed: true`. A key belongs to the token\'s account, this operation ' +
  'and the record it targets, and is remembered for 24 hours (a create key keeps naming the record it created). ' +
  'Sending it again with another body gets a 422 problem with code `idempotency_key_reused`; an update sent ' +
  'again while the first is still being processed gets a 409 problem with code `idempotency_in_progress` and ' +
  '`Retry-After`.';

const updateRaceNote =
  'A locked, archived or trashed record is read-only: the only update it takes is a body whose one member ' +
  'unlocks it (`isLocked: false`), unarchives it (`isArchived: false`) or restores it from the trash ' +
  '(`trashedAt: null`), and a trashed record takes only the restore. Any other update of it, one that combines ' +
  'such a member with other changes included, gets a 409 problem with code `read_only` and nothing changes. ' +
  'The update applies only while the record still exists and is visible to this token: if it is deleted or ' +
  'hidden before the write lands, the request gets a 404 problem, and if it becomes read-only first, a 409 ' +
  'problem with code `read_only`; nothing changes then. If a reference field the body leaves out changes ' +
  'before the write lands, the request gets a 409 problem with code `conflict` and nothing changes.';

const locationHeader = { type: 'string', description: 'Path of the created record.' };

const replayedHeader = {
  type: 'string',
  enum: ['true'],
  description: 'Present when the response replays an earlier request with the same Idempotency-Key.'
};

const idempotencyHeader = {
  'Idempotency-Key': {
    type: 'string',
    minLength: 1,
    maxLength: 255,
    description: 'Client-chosen key that makes retries of this write safe.'
  }
};

function listParameters(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  paged: boolean
): Record<string, JsonSchema> {
  const sorts = contract.sorts.flatMap((field) => [field, `-${field}`]);
  const visible = sharedFieldConstraint(app, contract);
  return {
    ...Object.fromEntries(contract.filters.map((name) => {
      const field = resolveApiField(contract.resource, name);
      const schema: JsonSchema = { type: field.kind === 'integer' ? 'integer' : field.kind };
      if (field.enum) schema.enum = [...field.enum];
      if (visible && name === 'resource') schema.enum = visible;
      return [name, { ...schema, description: `Only records whose ${name} equals this value.` }];
    })),
    ...(offersInactiveAncestors(contract)
      ? {
          [INACTIVE_ANCESTORS_PARAMETER]: {
            type: 'boolean',
            default: false,
            description: 'Also list records under an inactive (archived or trashed) parent. Archived records ' +
              'themselves still need `isArchived=true`, which already lists them whatever their parent; trashed ' +
              'records are never listed.'
          }
        }
      : {}),
    sort: { type: 'string', enum: sorts, default: '-createdAt', description: 'Sort field; a leading `-` sorts descending.' },
    ...(paged
      ? {
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
          cursor: { type: 'string', description: 'The `nextCursor` of the previous page, with the same `sort`.' }
        }
      : {})
  };
}

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: '400 invalid parameter, cursor, path or header',
  401: '401 missing, invalid, expired or revoked personal access token, or a session token (with WWW-Authenticate)',
  403: '403 token lacks the scope or may not reach the record',
  404: '404 no visible record with that id',
  405: '405 method not served for this path (with Allow)',
  409: '409 the record an Idempotency-Key created is no longer visible, a request with that key is still in progress (with Retry-After), the record changed while an update ran, the record is locked, archived or trashed and the update does more than unlock, unarchive or restore it (read_only), or the account uses end-to-end encryption (end_to_end_encrypted)',
  413: '413 body larger than 64 KiB',
  422: '422 invalid body, a reference to a record that does not exist or is not visible, or an Idempotency-Key reused with another body',
  429: '429 rate limited'
};

/**
 * The `4XX` and `5XX` problem responses, listing the client statuses an
 * operation answers with. The service sends them as application/problem+json.
 */
function errorResponses(...statuses: number[]): Record<string, { description: string; schema: JsonSchema }> {
  const schema = problemSchema as unknown as JsonSchema;
  return {
    '4XX': {
      description: `Problem details (application/problem+json): ${statuses.map((status) => ERROR_DESCRIPTIONS[status]).join('; ')}.`,
      schema
    },
    '5XX': {
      description: 'Problem details (application/problem+json): 500 internal error; 503 service unavailable.',
      schema
    }
  };
}

function searchRoute(app: InterfaceApp, services: InterfaceApiServices | undefined): Route {
  const searchable = searchableResources(app);
  return {
    method: 'GET',
    path: `${interfaceContract[app].restPath}/search`,
    handler: serve(app, 'read', services, (caller, ctx) => search(searchable, caller, ctx)),
    meta: {
      operationId: 'search',
      summary: 'Search records',
      description: `Full-text search over ${searchable.join(', ')}. Requires ${interfaceContract[app].scopes.read}${app === 'nucleum' ? '' : ' (or nucleum)'}.`,
      tags: ['search'],
      query: {
        q: { type: 'string', minLength: 1, maxLength: 256, description: 'Search text (required).' },
        resource: { type: 'string', enum: searchable, description: 'Search only this resource.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_LIMIT, default: DEFAULT_SEARCH_LIMIT }
      },
      responses: {
        200: {
          description: 'Matches, best first.',
          schema: {
            title: 'SearchResults',
            type: 'object',
            required: ['data'],
            properties: {
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['resource', 'id', 'score', 'record'],
                  properties: {
                    resource: { type: 'string', enum: searchable },
                    id: { type: 'string' },
                    score: { type: 'number' },
                    record: { type: 'object' }
                  }
                }
              }
            }
          }
        },
        ...errorResponses(400, 401, 403, 429)
      }
    }
  };
}

/**
 * Resources an app searches: those with search indices that its tokens reach
 * without a shared filter (DataFn search cannot filter shared rows), or every
 * indexed one for `nucleum`.
 */
export function searchableResources(app: InterfaceApp): string[] {
  return interfaceContract[app].resources.filter((resource) => {
    const indices = nucleumDatafnSchema.resources.find((entry) => entry.name === resource)
      ?.indices as { search?: readonly string[] } | undefined;
    return (indices?.search?.length ?? 0) > 0 && resolveInterfaceSharedFilter(app, resource) === null;
  });
}

type Handler = (caller: Caller, ctx: RouteContext, request: Request) => Promise<Response>;

function serve(
  app: InterfaceApp,
  access: Access,
  services: InterfaceApiServices | undefined,
  handler: Handler
) {
  return async (request: Request, ctx: RouteContext): Promise<Response> => {
    try {
      return await handler(await resolveCaller(app, access, request, services), ctx, request);
    } catch (error) {
      return toProblem(error, services).toResponse();
    }
  };
}

type ScopedSession = Extract<AuthFnSession, { type: 'api-key' }>;

const oauthWrites = new WeakMap<Request, {
  reauthorize(): Promise<ScopedSession>;
  failure?: { cause: unknown };
}>();

/** Reauthorizes an OAuth write for this exact in-process request object, if registered. */
export function authorizedAppOAuthWrite(request: Request): Promise<ScopedSession> | undefined {
  const write = oauthWrites.get(request);
  return write?.reauthorize().catch((error: unknown) => {
    write.failure = { cause: error };
    throw error;
  });
}

function grantCovers(grant: AppGrant, app: InterfaceApp): boolean {
  return grant === 'all' || (app !== 'nucleum' && grant.has(app));
}

/** A bearer identity with the scoped API-key session shape DataFn expects in-process. */
export interface AppToken {
  kind: 'api-key' | 'oauth';
  clientId: string;
  session: ScopedSession;
  tokenRequest: Request;
}

/** Reads the bearer credential used by the public interfaces. */
export function requireAppBearer(app: InterfaceApp, request: Request): string {
  const bearer = readBearerToken(request);
  if (!bearer) throw unauthenticatedAppToken(app, 'Send a personal access token as a Bearer token.');
  return bearer;
}

/** Resolves a user-owned PAT or a live OAuth access token for this app. */
export async function resolveAppToken(
  app: InterfaceApp,
  bearer: string,
  request: Request,
  services: Pick<InterfaceApiServices, 'authenticate' | 'verifyOAuthAccess'>
): Promise<AppToken> {
  const headers = new Headers(request.headers);
  headers.delete('cookie');
  const tokenRequest = new Request(request.url, { method: request.method, headers, signal: request.signal });
  let session: AuthFnSession | null;
  try {
    session = await services.authenticate(tokenRequest);
  } catch (error) {
    if (error instanceof AuthFnError && error.status === 401) throw unauthenticatedAppToken(app, error.message);
    throw error;
  }
  if (session?.actorType === 'user') {
    if (session.type === 'api-key') return { kind: 'api-key', clientId: session.id, session, tokenRequest };
    throw unauthenticatedAppToken(app, 'Send a personal access token, not a session token.');
  }
  return resolveAppOAuthToken(app, bearer, tokenRequest, services);
}

async function resolveAppOAuthToken(
  app: InterfaceApp,
  bearer: string,
  tokenRequest: Request,
  services: Pick<InterfaceApiServices, 'verifyOAuthAccess'>
): Promise<AppToken> {
  const oauth = await services.verifyOAuthAccess?.(bearer, appOAuthResource(app));
  if (!oauth || !(oauth.expiresAt.getTime() > Date.now())) throw unauthenticatedAppToken(app);
  const subject = { actorType: 'user', actorId: oauth.userId } as const;
  return {
    kind: 'oauth',
    clientId: oauth.clientId,
    tokenRequest,
    session: {
      ...subject,
      subject,
      id: oauth.tokenId,
      type: 'api-key',
      credential: { type: 'api-key', id: oauth.tokenId },
      methods: [],
      resourceIds: [],
      scopes: oauth.scopes,
      expiresAt: oauth.expiresAt
    }
  };
}

/** Resolves fresh app scopes for a previously authenticated OAuth caller. */
export async function reauthorizeAppOAuthToken(
  app: InterfaceApp,
  access: Access,
  token: AppToken,
  services: Pick<InterfaceApiServices, 'verifyOAuthAccess'>
): Promise<ScopedSession> {
  const { tokenRequest } = token;
  const fresh = await resolveAppOAuthToken(app, requireAppBearer(app, tokenRequest), tokenRequest, services);
  if (fresh.session.id !== token.session.id || fresh.session.actorId !== token.session.actorId ||
      fresh.clientId !== token.clientId) throw unauthenticatedAppToken(app);
  return { ...fresh.session, scopes: requireAppScopes(app, access, fresh.session) };
}

/** Applies the same app scopes and 403 challenge to both public interface transports. */
export function requireAppScopes(app: InterfaceApp, access: Access, session: Pick<AuthFnSession, 'scopes'>): string[] {
  const grants = resolveAppScopeAccess(session);
  const scopes = interfaceContract[app].scopes;
  const needed = access === 'read' ? [scopes.read] : [scopes.read, scopes.write];
  if (!grantCovers(grants.read, app) || (access === 'write' && !grantCovers(grants.write, app))) {
    throw new ApiProblem(403, 'insufficient_scope', `This token needs ${needed.join(' and ')}.`, { scopes: needed }, {
      'www-authenticate': `Bearer realm="${app}", error="insufficient_scope", scope="${needed.join(' ')}"`
    });
  }
  return grantCovers(grants.write, app) ? [scopes.read, scopes.write] : [scopes.read];
}

/** Authenticates a bearer token for this app and requires the requested REST access. */
export async function authenticateAppToken(
  app: InterfaceApp,
  access: Access,
  request: Request,
  services: Pick<InterfaceApiServices, 'authenticate' | 'verifyOAuthAccess'>
) {
  const token = await resolveAppToken(app, requireAppBearer(app, request), request, services);
  const scopes = requireAppScopes(app, access, token.session);
  if (token.kind === 'oauth' && access === 'write') {
    oauthWrites.set(token.tokenRequest, {
      reauthorize: () => reauthorizeAppOAuthToken(app, access, token, services)
    });
  }
  return { ...token, scopes };
}

/** Preserves the interface's 401 response and bearer challenge. */
export function unauthenticatedAppToken(app: InterfaceApp, detail = 'The token is not valid.'): ApiProblem {
  return new ApiProblem(401, 'unauthenticated', detail, {}, { 'www-authenticate': `Bearer realm="${app}"` });
}

/** Authenticates the caller as `authenticateAppToken` does and narrows its session to this app's scopes for DataFn. */
async function resolveCaller(
  app: InterfaceApp,
  access: Access,
  request: Request,
  services: InterfaceApiServices | undefined
): Promise<Caller> {
  if (!services) {
    throw new ApiProblem(503, 'unavailable', 'This router only describes the API.');
  }
  const { session, tokenRequest, scopes } = await authenticateAppToken(app, access, request, services);
  const narrowed = { ...session, scopes };
  const server = await services.getSyncServer();
  return {
    executor: server.executor,
    context: { request: tokenRequest, session: narrowed, publicLink: null, regionId: services.regionId },
    actorId: session.actorId,
    services
  };
}

/** For an app-scoped token, the filter that keeps a `field`-shared resource to the app's types. */
function sharedFieldConstraint(app: InterfaceApp, contract: InterfaceResourceContract): string[] | null {
  const shared = resolveInterfaceSharedFilter(app, contract.resource as InterfaceExposedResource);
  if (shared?.kind !== 'field') return null;
  const visible = resolveInterfaceVisibleTypes(app);
  return visible === 'all' ? null : [...visible];
}

/**
 * The DataFn condition of a list filter. `isArchived=false` lists every record
 * that is not archived, a record that never stored the field included, as
 * DataFn's own archive check (`ne: true`) reads it; `eq: false` would leave
 * such a record out.
 */
function filterCondition(name: string, value: unknown): unknown {
  return name === 'isArchived' && value === false ? { ne: true } : value;
}

async function listRecords(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  ctx: RouteContext
): Promise<Response> {
  const paged = resolveInterfaceSharedFilter(app, contract.resource as InterfaceExposedResource)?.paged !== false;
  const params = ctx.query;
  const ancestors = offersInactiveAncestors(contract);
  const known = new Set<string>([
    ...contract.filters,
    'sort',
    ...(paged ? ['limit', 'cursor'] : []),
    ...(ancestors ? [INACTIVE_ANCESTORS_PARAMETER] : [])
  ]);
  for (const name of new Set(params.keys())) {
    if (!known.has(name)) throw parameterProblem(name, `Unknown query parameter ${name}.`);
    if (params.getAll(name).length > 1) throw parameterProblem(name, `${name} may be given once.`);
  }
  const filters: Row = {};
  for (const name of contract.filters) {
    const raw = params.get(name);
    if (raw === null) continue;
    const value = parseFilterValue(resolveApiField(contract.resource, name), raw);
    if (value === undefined) throw parameterProblem(name, `${name} has an invalid value.`);
    filters[name] = filterCondition(name, value);
  }
  const visible = sharedFieldConstraint(app, contract);
  if (visible) {
    const requested = filters.resource;
    if (requested !== undefined && !visible.includes(String(requested))) {
      throw parameterProblem('resource', `resource must be one of ${visible.join(', ')}.`);
    }
    filters.resource = requested ?? { in: visible };
  }
  const sort = params.get('sort') ?? '-createdAt';
  if (!contract.sorts.includes(sort.replace(/^-/, ''))) {
    throw parameterProblem('sort', `sort must be one of ${contract.sorts.join(', ')}, optionally prefixed with -.`);
  }
  let includeAncestors = false;
  const rawAncestors = ancestors ? params.get(INACTIVE_ANCESTORS_PARAMETER) : null;
  if (rawAncestors !== null) {
    if (rawAncestors !== 'true' && rawAncestors !== 'false') {
      throw parameterProblem(INACTIVE_ANCESTORS_PARAMETER, `${INACTIVE_ANCESTORS_PARAMETER} must be true or false.`);
    }
    includeAncestors = rawAncestors === 'true';
  }
  const metadata = listMetadata(filters.isArchived === true, includeAncestors);
  if (!paged) {
    const result = await run<QueryResult>(() => caller.executor.query({
      resource: contract.resource,
      version: 1,
      filters,
      sort: [sort, 'id'],
      ...(metadata ? { metadata } : {})
    }, caller.context), 'read', caller.services);
    return Response.json({ data: result.data.map((row) => project(contract, row)), nextCursor: null });
  }
  const limit = parseLimit(params.get('limit'), DEFAULT_LIMIT, MAX_LIMIT);
  const raw = params.get('cursor');
  const sortField = resolveApiField(contract.resource, sort.replace(/^-/, ''));
  const cursor = raw === null ? null : decodeCursor(raw, sort, sortField);
  const required = filters[sortField.name];
  if (cursor && cursor.value !== null && required !== undefined && !isOperatorSet(required) &&
    canonicalJson(required) !== canonicalJson(cursor.value)) {
    throw parameterProblem('cursor', `cursor does not match the ${sortField.name} filter of this list.`);
  }
  // One row past the page shows whether another follows; DataFn reads at
  // most MAX_LIMIT rows a query, so a full-size page probes for it instead.
  const rows = await keysetPage(contract, caller, { filters, metadata }, sort, cursor, Math.min(limit + 1, MAX_LIMIT));
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const after = last ? { sort, value: sortValue(last, sortField), id: String(last.id) } : null;
  const more = rows.length > limit || (after !== null && rows.length === MAX_LIMIT &&
    (await keysetPage(contract, caller, { filters, metadata }, sort, after, 1)).length > 0);
  return Response.json({
    data: page.map((row) => project(contract, row)),
    nextCursor: more && after ? encodeCursor(after) : null
  });
}

/**
 * DataFn leaves archived records, and records under an archived or trashed
 * ancestor, out of every read unless asked. A list filtered on
 * isArchived=true asks for archived records wherever they sit;
 * includeInactiveAncestors adds the records under an inactive ancestor and
 * keeps archived records out. Trashed records stay hidden either way.
 */
function listMetadata(archived: boolean, includeAncestors: boolean): Row | undefined {
  if (archived) return INCLUDE_INACTIVE;
  return includeAncestors ? { includeAncestorInactive: true } : undefined;
}

interface Cursor {
  sort: string;
  /** The last row's sort field value; null once the page reached rows without one. */
  value: string | number | boolean | null;
  id: string;
}

function sortValue(row: Row, field: ApiField): Cursor['value'] {
  const value = serializeField(field, row[field.name]);
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

/** The cursor value as the sort field's kind, or `undefined` when it is not one. */
function cursorValue(field: ApiField, value: unknown): Cursor['value'] | undefined {
  if (value === null) return null;
  if (field.kind === 'number' || field.kind === 'integer') {
    const number = serializeField(field, value);
    if (typeof number !== 'number') return undefined;
    // Integer fields are bigint columns, which compare only with whole numbers.
    const valid = field.kind === 'integer' ? Number.isSafeInteger(number) : Number.isFinite(number);
    return valid ? number : undefined;
  }
  if (field.kind === 'string') return typeof value === 'string' ? value : undefined;
  if (field.kind === 'boolean') return typeof value === 'boolean' ? value : undefined;
  return undefined;
}

function isOperatorSet(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads up to `want` rows after the cursor: rows with a value for the sort
 * field first, in sort order with `id` breaking ties, then rows without one
 * by `id`. Each segment is a filtered query the database orders and limits,
 * so a page never depends on where an adapter sorts nulls or on DataFn
 * comparing values outside the database.
 */
async function keysetPage(
  contract: InterfaceResourceContract,
  caller: Caller,
  { filters, metadata }: { filters: Row; metadata?: Row },
  sort: string,
  cursor: Cursor | null,
  want: number
): Promise<Row[]> {
  const field = sort.replace(/^-/, '');
  const segments: { where: Record<string, Row>; sort: string[] }[] = [];
  if (cursor === null) {
    segments.push({ where: { [field]: { is_not_null: true } }, sort: [sort, 'id'] });
  } else if (cursor.value !== null) {
    segments.push({ where: { [field]: { eq: cursor.value }, id: { gt: cursor.id } }, sort: ['id'] });
    segments.push({
      where: { [field]: { [sort.startsWith('-') ? 'lt' : 'gt']: cursor.value, is_not_null: true } },
      sort: [sort, 'id']
    });
  }
  if (field !== 'id') {
    segments.push({
      where: { [field]: { is_null: true }, ...(cursor?.value === null ? { id: { gt: cursor.id } } : {}) },
      sort: ['id']
    });
  }
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (rows.length >= want) break;
    const segmentFilters = withConditions(filters, segment.where);
    if (segmentFilters === null) continue;
    // A row whose sort value changed after an earlier segment read it can
    // come back here; only rows this page holds can repeat, so reading
    // `want` rows still leaves enough new ones.
    const result = await run<QueryResult>(() => caller.executor.query({
      resource: contract.resource,
      version: 1,
      filters: segmentFilters,
      sort: segment.sort,
      limit: want,
      ...(metadata ? { metadata } : {})
    }, caller.context), 'read', caller.services);
    for (const row of result.data) {
      const id = String(row.id);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push(row);
      if (rows.length >= want) break;
    }
  }
  return rows;
}

/**
 * Adds operator conditions to the caller's filters, keeping both. Returns
 * null when one operator would need two different values, which no row meets.
 */
function withConditions(filters: Row, conditions: Record<string, Row>): Row | null {
  const merged: Row = { ...filters };
  for (const [name, ops] of Object.entries(conditions)) {
    const existing = merged[name];
    const combined: Row = isOperatorSet(existing) ? { ...existing } : existing === undefined ? {} : { eq: existing };
    for (const [op, operand] of Object.entries(ops)) {
      if (op in combined && canonicalJson(combined[op]) !== canonicalJson(operand)) return null;
      combined[op] = operand;
    }
    merged[name] = combined;
  }
  return merged;
}

/**
 * Reads one record by id, whether or not it or an ancestor is archived (a
 * write's readback and replay must find what it wrote). Trashed records and
 * records this app's token may not see read as missing.
 */
async function getRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  id: string
): Promise<Row> {
  const row = await findRecord(app, contract.resource, caller, id);
  if (!row) throw notVisible(contract, id);
  return project(contract, row);
}

/** Reads one stored record by id as `getRecord` does, trashed records included with `trashed`. */
async function findRecord(
  app: InterfaceApp,
  resource: string,
  caller: Caller,
  id: string,
  trashed = false
): Promise<Row | null> {
  if (!id.startsWith(`${resourceIdPrefix(resource)}:`)) return null;
  const result = await run<QueryResult>(() => caller.executor.query(recordQuery(app, resource, id, trashed), caller.context),
    'read', caller.services);
  return result.data.find((entry) => entry.id === id) ?? null;
}

/** The DataFn query reading one record by id the way `findRecord` does. */
function recordQuery(app: InterfaceApp, resource: string, id: string, trashed = false): Row {
  const filters: Row = { id: { eq: id } };
  const shared = resolveInterfaceSharedFilter(app, resource as InterfaceExposedResource);
  const visible = resolveInterfaceVisibleTypes(app);
  if (shared?.kind === 'field' && visible !== 'all') filters.resource = { in: [...visible] };
  return {
    resource,
    version: 1,
    filters,
    metadata: trashed ? { ...INCLUDE_INACTIVE, includeTrashed: true } : INCLUDE_INACTIVE,
    ...(shared?.paged !== false ? { limit: 1 } : {})
  };
}

/**
 * Reads the record an update targets, trashed or not, since the read-only row
 * policy answers an update of a trashed record. Null when it is missing or
 * this token may not see it.
 */
function findUpdateTarget(app: InterfaceApp, contract: InterfaceResourceContract, caller: Caller, id: string): Promise<Row | null> {
  return findRecord(app, contract.resource, caller, id, contract.readOnly.includes('trashed'));
}

/** The 409 problem for an update the read-only row policy refuses. */
function readOnlyProblem(contract: InterfaceResourceContract, states: readonly InterfaceReadOnlyState[]): ApiProblem {
  const clears = states.includes('trashed')
    ? 'only a body of just `trashedAt: null` restores it'
    : `only a body of just ${states.map((state) => READ_ONLY_CLEARS[state]).join(' or just ')} changes it`;
  return new ApiProblem(409, 'read_only', `The ${contract.resource} is ${states.join(' and ')}; ${clears}.`);
}

const READ_ONLY_CLEARS: Record<InterfaceReadOnlyState, string> = {
  locked: '`isLocked: false`',
  archived: '`isArchived: false`',
  trashed: '`trashedAt: null`'
};

/** The row as it reads with none of the read-only states its resource declares. */
function withoutReadOnlyStates(contract: InterfaceResourceContract, row: Row): Row {
  const cleared: Row = { ...row };
  for (const state of contract.readOnly) {
    const { field, cleared: value } = interfaceReadOnlyStates[state];
    cleared[field] = value;
  }
  return cleared;
}

/** The DataFn operation that applies an update the read-only row policy allows. */
function updateOperation(update: InterfaceUpdatePolicyResult): 'merge' | 'unarchive' | 'restore' {
  if (update.kind !== 'clear') return 'merge';
  if (update.state === 'archived') return 'unarchive';
  if (update.state === 'trashed') return 'restore';
  return 'merge';
}

/**
 * The condition DataFn checks on the stored row inside an update's write: the
 * row must still exist (DataFn fails a guard on a missing row), must not be
 * trashed unless the update restores it, and must still hold a type this app
 * may see. Of the read-only states the resource declares, a state the row was
 * read without must still be unset, and the state a clear clears must still
 * be set, so the update still meets the read-only row policy on the row it
 * writes. A delete, trash, lock, archive or change of type that lands after
 * the existence check fails the guard, so the write neither recreates nor
 * changes the row. The reference fields the body leaves alone must still
 * hold the values read before, because DataFn's readback omits them and the
 * answer takes them from that read.
 */
function updateGuard(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  before: Row,
  body: Row,
  update: InterfaceUpdatePolicyResult
): Row {
  const resource = contract.resource;
  const guard: Row = {};
  if (hasCapability(resource, 'trash')) guard.trashedAt = { is_null: true };
  const states = resolveInterfaceRowStates(contract, before);
  for (const state of contract.readOnly) {
    const { field } = interfaceReadOnlyStates[state];
    const set = state === 'trashed' ? { is_not_null: true } : { eq: true };
    const unset = state === 'trashed' ? { is_null: true } : { ne: true };
    if (update.kind === 'clear' && update.state === state && states.includes(state)) guard[field] = set;
    else if (states.includes(state)) delete guard[field];
    else guard[field] = unset;
  }
  const shared = resolveInterfaceSharedFilter(app, resource as InterfaceExposedResource);
  const visible = resolveInterfaceVisibleTypes(app);
  if (shared?.kind === 'field' && visible !== 'all') guard.resource = { in: [...visible] };
  for (const name of referenceFields(contract)) {
    if (name in body) continue;
    guard[name] = before[name] === undefined || before[name] === null ? { is_null: true } : { eq: before[name] };
  }
  return guard;
}

/** The contract's many-one reference fields, which DataFn leaves out of a transact read. */
function referenceFields(contract: InterfaceResourceContract): string[] {
  return contract.fields.filter((name) => referenceTarget(contract.resource, name) !== null);
}

function hasCapability(resource: string, capability: string): boolean {
  const schema = nucleumDatafnSchema as { capabilities?: readonly unknown[] };
  const declared = nucleumDatafnSchema.resources.find((entry) => entry.name === resource) as
    { capabilities?: readonly unknown[] } | undefined;
  return [...(schema.capabilities ?? []), ...(declared?.capabilities ?? [])].includes(capability);
}

/** The resource a many-one reference field names, such as a task's `objectiveId`. */
function referenceTarget(resource: string, name: string): string | null {
  const relations = nucleumDatafnSchema.relations as readonly RelationDeclaration[] | undefined;
  const relation = (relations ?? []).find((entry) => entry.type === 'many-one' && entry.fkField === name &&
    typeof entry.from === 'string' && entry.from === resource && typeof entry.to === 'string');
  return relation ? relation.to as string : null;
}

/**
 * Refuses a write whose reference fields name a record that does not exist
 * or that this token cannot see: storage without foreign keys would keep a
 * dangling reference and PostgreSQL would fail the write.
 */
async function checkReferences(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  body: Row
): Promise<void> {
  const errors: { pointer: string; detail: string }[] = [];
  for (const [name, value] of Object.entries(body)) {
    const target = typeof value === 'string' ? referenceTarget(contract.resource, name) : null;
    if (!target) continue;
    let found: Row | null;
    try {
      found = await findRecord(app, target, caller, value as string);
    } catch (error) {
      if (!(error instanceof ApiProblem) || (error.status !== 403 && error.status !== 404)) throw error;
      found = null;
    }
    if (!found) errors.push({ pointer: `/${name}`, detail: `${name} names no ${target} visible to this token.` });
  }
  if (errors.length > 0) throw validationProblem(errors);
}

/**
 * Runs a write's mutation after checking its references. When the mutation
 * fails for another reason than an id conflict or a failed update guard, its
 * references are checked again, so a referenced record removed meanwhile (a
 * database foreign-key failure) answers 422 rather than 500.
 */
async function mutateChecked(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  body: Row,
  payload: Row
): Promise<Written> {
  await checkReferences(app, contract, caller, body);
  let written: Written;
  try {
    written = await mutate(app, caller, payload);
  } catch (error) {
    if (error instanceof ApiProblem && error.status >= 500) await checkReferences(app, contract, caller, body);
    throw error;
  }
  const { result } = written;
  if (!result.ok && !isIdConflict(result) && !isGuardFailure(result)) {
    await checkReferences(app, contract, caller, body);
  }
  return written;
}

async function createRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  ctx: RouteContext,
  request: Request,
  collectionPath: string
): Promise<Response> {
  const body = validateWriteBody(contract, 'create', await readBody(ctx));
  const visible = sharedFieldConstraint(app, contract);
  if (visible && !visible.includes(String(body.resource))) {
    throw validationProblem([{ pointer: '/resource', detail: `resource must be one of ${visible.join(', ')}.` }]);
  }
  const claimedAt = Date.now();
  const keyed = await idempotency(app, request.headers.get('idempotency-key'), caller, body, ['create', contract.resource], 201);
  // A keyed create derives its id from the key, so a retry that misses
  // DataFn's replay record (overlapping or interrupted) meets the first row.
  const id = keyed.enabled
    ? keyedId(contract.resource, keyed.key)
    : `${resourceIdPrefix(contract.resource)}:${crypto.randomUUID()}`;
  const respond = (record: Row, replayed: boolean) => Response.json(record, {
    status: 201,
    headers: {
      location: `${collectionPath}/${encodeURIComponent(id)}`,
      ...(replayed ? { 'idempotent-replayed': 'true' } : {})
    }
  });
  if (keyed.state === 'done') return respond(await keyedRecord(app, contract, caller, id), true);
  // A create still in progress under this key needs no wait: its id is
  // taken, so this insert either replays it by its mutation id or fails the
  // body match.
  return keyed.write(async (committed) => {
    // After a finished key replays, and before anything is stored.
    await refuseEncrypted(caller);
    const record = { ...body };
    applyDerivedFields(contract, record);
    const { result, row } = await mutateChecked(app, contract, caller, body, {
      resource: contract.resource,
      version: 1,
      operation: 'insert',
      id,
      record,
      ...keyed.mutation
    });
    if (result.ok) {
      await committed();
      // A replayed create whose record is gone meanwhile has nothing to answer with.
      if (row === null) throw result.deduped === true ? idempotencyConflict() : notVisible(contract, id);
      // A replay reconciles the index with the stored row, rechecking
      // encryption, since the write it replays may have failed to index.
      if (result.deduped === true) await indexReplayedSet(app, caller, contract.resource, [id]);
      else await indexWritten(caller, contract.resource, row);
      return respond(project(contract, await withScopedItems(app, caller, contract.resource, row)), result.deduped === true);
    }
    if (!keyed.enabled || !isIdConflict(result)) throw mutationProblem(result, caller);
    const stored = await matchKeyedRecord(app, contract, caller, id, body);
    await committed();
    return respond(stored, true);
  }, async (progress) => {
    // Storage shows the create committed although this request failed: it
    // settles the key, so bring the index up to the record it never indexed.
    const stored = await storedKeyedRecord(app, contract, caller, id, body);
    if (stored === null) return false;
    // Unless this request's own write may have committed, the record is an
    // overlapping create's only if it was written while this request held
    // the key. A record an older claim's body stored predates this claim by
    // the retention window, and storage cannot otherwise tell it from this
    // body's when the two differ only in a defaulted field. The lease allows
    // for clock skew between the instances that stamp `createdAt`.
    if (progress !== 'in_doubt' && !writtenSince(stored, claimedAt - IDEMPOTENCY_LEASE_MS)) return false;
    await indexReplayedSet(app, caller, contract.resource, [id]);
    return true;
  });
}

/**
 * Applies a PATCH under the read-only row policy. A target gone or hidden
 * answers 404, and one the policy keeps from this update 409 `read_only`,
 * before anything is stored, which frees the claim this request holds. The
 * write carries `updateGuard`, which DataFn checks on the stored row inside
 * it, so an update never recreates or changes a row deleted, hidden or made
 * read-only since that read. When the write fails nothing was written: a
 * record gone or hidden answers 404, one made read-only meanwhile 409
 * `read_only`, and one whose unchanged reference moved 409 `conflict`, so
 * the caller retries.
 *
 * A keyed update the policy refuses may repeat one that committed before the
 * row became read-only, whose claim is gone while DataFn's receipt remains.
 * DataFn replays a receipt before it checks the guard, so such an update goes
 * on as it would on the row without its read-only states, with the guard that
 * row would get: every read-only state must be unset. A fresh write then
 * fails the guard and rolls back, receipt included, while the row stays
 * read-only, and a failed reference or encryption check or a rate-limited
 * write still answers 409 `read_only`, as the refusal did before the write.
 */
async function updateRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  ctx: RouteContext,
  request: Request
): Promise<Response> {
  const body = validateWriteBody(contract, 'update', await readBody(ctx));
  const id = ctx.params.id;
  // The key is looked up before the target is read, so a lapsed key answers
  // 409 with its Retry-After even once the record is gone or hidden.
  const keyed = await idempotency(app, request.headers.get('idempotency-key'), caller, body, ['update', contract.resource, id], 200);
  const respond = (record: Row, replayed: boolean) => Response.json(record, {
    headers: replayed ? { 'idempotent-replayed': 'true' } : {}
  });
  if (keyed.state === 'done') return respond(await getRecord(app, contract, caller, id), true);
  if (keyed.state === 'in_progress') {
    if (!await findUpdateTarget(app, contract, caller, id)) throw notVisible(contract, id);
    // Two overlapping updates would each derive fields such as a completion
    // time, so the later one waits for the first instead of writing.
    throw idempotencyInProgress();
  }
  return keyed.write(async (committed) => {
    const found = await findUpdateTarget(app, contract, caller, id);
    if (!found) throw notVisible(contract, id);
    const refused = resolveInterfaceUpdatePolicy(contract, found, body);
    if (refused.kind === 'refused' && !keyed.enabled) throw readOnlyProblem(contract, refused.states);
    const before = refused.kind === 'refused' ? withoutReadOnlyStates(contract, found) : found;
    const update = refused.kind === 'refused' ? resolveInterfaceUpdatePolicy(contract, before, body) : refused;
    if (update.kind === 'refused') throw readOnlyProblem(contract, update.states);
    const stillRefused = (error: unknown): unknown =>
      refused.kind === 'refused' && error instanceof ApiProblem &&
      ['end_to_end_encrypted', 'validation_failed', 'rate_limited'].includes(error.code)
        ? readOnlyProblem(contract, refused.states)
        : error;
    // After a finished key replays, and before anything is stored.
    await refuseEncrypted(caller).catch((error: unknown) => { throw stillRefused(error); });
    const operation = updateOperation(update);
    const record = { ...body };
    applyDerivedFields(contract, record);
    let written: Written;
    const payload = {
      resource: contract.resource,
      version: 1,
      operation,
      id,
      ...(operation === 'merge' ? { record } : {}),
      if: updateGuard(app, contract, before, body, update),
      ...keyed.mutation
    };
    try {
      written = await mutateChecked(app, contract, caller, body, payload)
        .catch((error: unknown) => { throw stillRefused(error); });
    } catch (error) {
      // App-scope authorization in the same DataFn call refuses a record whose
      // type left this app's view after the existence check: that is a record
      // this token no longer sees.
      if (error instanceof ApiProblem && error.status === 403 &&
        !await findUpdateTarget(app, contract, caller, id)) throw notVisible(contract, id);
      throw error;
    }
    const { result, row } = written;
    if (!result.ok) {
      const after = await findUpdateTarget(app, contract, caller, id)
        .catch((error: unknown) => { throw stillRefused(error); });
      if (!after) throw notVisible(contract, id);
      if (!isGuardFailure(result)) throw mutationProblem(result, caller);
      const now = resolveInterfaceUpdatePolicy(contract, after, body);
      if (now.kind === 'refused') throw readOnlyProblem(contract, now.states);
      throw new ApiProblem(409, 'conflict', `The ${contract.resource} changed while this update ran; retry it.`);
    }
    await committed();
    // The row left this token's view in the same transaction: nothing to answer with or index.
    if (row === null) throw notVisible(contract, id);
    await indexWritten(caller, contract.resource, row);
    return respond(project(contract, await withScopedItems(app, caller, contract.resource, row)), result.deduped === true);
  });
}

/** The most records one `createRecordSet` write stores: DataFn's limit on the steps of a transact call. */
export const MAX_RECORD_SET = 100;

/**
 * A set of new records of one resource that a server function (such as a
 * capture tool) stores together. The records come from server code, which
 * builds every field, so they skip the create route's field allowlist and
 * reference checks; a record may name only records of the set before it.
 */
export interface RecordSetWrite {
  resource: string;
  /** Names the operation an `Idempotency-Key` is scoped to, such as `capture_note`. */
  operation: string;
  /** The caller's input the set is built from: an `Idempotency-Key` is bound to it, as to a v1 body. */
  body: Row;
  idempotencyKey?: string;
  /**
   * How many records `build` returns, from 1 to `MAX_RECORD_SET`; at least 2
   * with an `Idempotency-Key`, whose records after the first carry the
   * body's fingerprint in their ids.
   */
  size: number;
  /**
   * The records, given their ids in write order: record `i` must have
   * `ids[i]`. The same body must always build the same records.
   */
  build(ids: readonly string[]): Row[];
}

/**
 * Stores a set of new records in one DataFn transact call as the bearer
 * token of `request`, which needs the app's write scope, with the v1 create
 * route's rules applied to the whole set: a write to an account with
 * end-to-end encryption is refused inside its transaction and stores
 * nothing, a failed record rolls every record back, an `Idempotency-Key`
 * derives every id (the first from the key, the rest from the key and the
 * body, so a repeat replays the first set and the key with another body
 * fails with `idempotency_key_reused`), and each stored record is indexed
 * for search after the commit. Answers 201 with
 * `{ data: [records] }` in write order, or the problem a v1 route would give.
 */
export async function createRecordSet(
  app: InterfaceApp,
  services: InterfaceApiServices,
  request: Request,
  write: RecordSetWrite
): Promise<Response> {
  try {
    const contract = resolveInterfaceResources(app).find((entry) => entry.resource === write.resource);
    if (!contract?.create) throw new Error(`${app} creates no ${write.resource} records.`);
    // The set's check tells this write's rows by the time DataFn stamps on them.
    if (!hasCapability(contract.resource, 'timestamps')) throw new Error(`${write.resource} records carry no creation time.`);
    if (!Number.isInteger(write.size) || write.size < 1 || write.size > MAX_RECORD_SET) {
      throw new Error(`A record set holds 1 to ${MAX_RECORD_SET} records.`);
    }
    if (write.idempotencyKey !== undefined && write.size < 2) throw new Error('A keyed record set holds at least 2 records.');
    const caller = await resolveCaller(app, 'write', request, services);
    const keyed = await idempotency(app, write.idempotencyKey ?? null, caller, write.body,
      [write.operation, contract.resource], 201);
    const ids = await recordSetIds(contract.resource, keyed, write.size);
    const respond = (rows: Row[], replayed: boolean) => Response.json({ data: rows }, {
      status: 201,
      headers: replayed ? { 'idempotent-replayed': 'true' } : {}
    });
    /**
     * Every 201 replay answers from the set's visible rows as they are now
     * and brings the search index up to the stored rows: the first write may
     * have stopped or failed before indexing. Removed or trashed records are
     * never restored.
     */
    const replay = async (committed: () => Promise<void>): Promise<Response> => {
      const answer = await replayKeyedRecordSet(app, contract, caller, ids);
      if (answer === null) throw idempotencyConflict();
      await committed();
      await indexReplayedSet(app, caller, contract.resource, ids);
      return respond(answer, true);
    };
    if (keyed.state === 'done') {
      buildRecordSet(write, ids);
      return await replay(async () => undefined);
    }
    if (keyed.state === 'in_progress') throw idempotencyInProgress();
    return await keyed.write(async (committed) => {
      const records = buildRecordSet(write, ids);
      await refuseEncrypted(caller).catch(async (error: unknown) => {
        if (keyed.enabled && error instanceof ApiProblem && error.code === 'end_to_end_encrypted') {
          await retractRefusedSet(app, caller, contract.resource, records);
        }
        throw error;
      });
      if (keyed.enabled && await keyedProvenance(caller, contract.resource, records) === 'reused') throw idempotencyKeyReused();
      const payloads = await Promise.all(records.map(async (record, index) => {
        const stored = { ...record };
        applyDerivedFields(contract, stored);
        return {
          resource: contract.resource,
          version: 1,
          operation: 'insert',
          id: ids[index],
          record: stored,
          ...(keyed.enabled ? { ...keyed.mutation, mutationId: await sha256Hex(`${String(keyed.mutation.mutationId)}\n${index}`) } : {})
        };
      }));
      const references = new Set(referenceFields(contract));
      let outcome: WrittenSet;
      try {
        outcome = await mutateAll(app, caller, payloads,
          (row, index) => holdsRecord(references, row, records[index]));
      } catch (error) {
        if (!(error instanceof RecordSetRejected)) throw error;
        const provenance = keyed.enabled ? await keyedProvenance(caller, contract.resource, records) : 'none';
        if (provenance === 'proven') return await replay(committed);
        if (provenance === 'reused') throw idempotencyKeyReused();
        if (keyed.enabled && error.used) throw idempotencyConflict();
        caller.services.logError?.('v1 record set rolled back: its ids did not hold its records', failureSummary(error));
        throw new ApiProblem(500, 'internal', 'The request could not be completed.');
      }
      const { result, rows } = outcome;
      if (result.ok) {
        if (rows.length !== ids.length || rows.some((row) => row === null)) {
          throw new Error('v1 record set committed without reading every record back');
        }
        await committed();
        const written = rows as Row[];
        await indexWritten(caller, contract.resource, ...written);
        const answered = await Promise.all(written.map((row) => withScopedItems(app, caller, contract.resource, row)));
        return respond(answered.map((row) => project(contract, row)), result.deduped === true);
      }
      if (!keyed.enabled) throw mutationProblem(result, caller);
      const provenance = await keyedProvenance(caller, contract.resource, records);
      if (provenance === 'proven') return await replay(committed);
      if (provenance === 'reused') throw idempotencyKeyReused();
      throw isIdConflict(result) ? idempotencyConflict() : mutationProblem(result, caller);
    }, async (progress) => progress !== undefined &&
      await keyedProvenance(caller, contract.resource, buildRecordSet(write, ids)) === 'proven');
  } catch (error) {
    return toProblem(error, services).toResponse();
  }
}

/** How often a KV update is planned again when the values it read change before it writes. */
const MAX_KV_UPDATE_ATTEMPTS = 3;

/**
 * New values for DataFn KV keys, planned by server code (such as a focus
 * tool) from the stored ones, for a write whose record lives only there.
 */
export interface KvUpdate {
  /** Names the operation an `Idempotency-Key` is scoped to, such as `start_focus_session`. */
  operation: string;
  /** The resource of the record the values describe, which its id starts with. */
  resource: string;
  /** The caller's input: an `Idempotency-Key` is bound to it, as to a v1 body. */
  body: Row;
  idempotencyKey?: string;
  keys: readonly string[];
  /** The whole new value of each key, or a thrown problem that refuses the write. */
  plan(stored: readonly unknown[], id: string): readonly Row[];
  /** The answer read from the values, or null when they no longer hold the record `id`. */
  answer(values: readonly unknown[], id: string): Row | null;
}

/**
 * Replaces KV values in one DataFn transact call as the bearer token of
 * `request`, which needs the app's write scope and DataFn's leave to write
 * the keys. The new values commit only while the stored ones are still those
 * they were planned from: the transaction first locks the rows and compares
 * them, and a change in between plans again, so racing writers never replace
 * each other's value unseen. No lock holds a key that is missing, and DataFn
 * can report another writer's insert of it as an internal error, so a failed
 * write also plans again when the values changed. An `Idempotency-Key` derives the record's id and
 * keeps the first answer, which a repeat returns without writing; a repeat
 * after the claim lapsed that only DataFn's receipt remembers answers from the
 * values, or `idempotency_conflict` when they hold another record. A key whose
 * claim ended gets that answer too once the record it derives is saved under
 * its resource, whatever the input, so no new values take a saved record's id.
 * Answers 201, or the problem a v1 route would give.
 */
export async function updateKv(
  app: InterfaceApp,
  services: InterfaceApiServices,
  request: Request,
  update: KvUpdate
): Promise<Response> {
  try {
    const caller = await resolveCaller(app, 'write', request, services);
    const namespace = resolveAccountUserNamespace(caller.actorId);
    const keyed = await idempotency(app, update.idempotencyKey ?? null, caller, update.body,
      [update.operation, update.resource], 201);
    const id = keyed.enabled
      ? keyedId(update.resource, keyed.key)
      : `${resourceIdPrefix(update.resource)}:${crypto.randomUUID()}`;
    const respond = (answer: string, replayed: boolean) => new Response(answer, {
      status: 201,
      headers: { 'content-type': 'application/json', ...(replayed ? { 'idempotent-replayed': 'true' } : {}) }
    });
    const readRows = async (read: StoredReader): Promise<(Row | null)[]> => {
      const rows: (Row | null)[] = [];
      for (const key of update.keys) rows.push(await read('kv', kvId(key), namespace));
      return rows;
    };
    const differs = (now: readonly (Row | null)[], before: readonly (Row | null)[]) =>
      now.some((row, index) => canonicalJson(row) !== canonicalJson(before[index]));
    const answerFrom = (rows: readonly (Row | null)[]): string | null => {
      const answer = update.answer(rows.map((row) => row?.value), id);
      return answer === null ? null : JSON.stringify(answer);
    };
    if (keyed.state === 'in_progress') throw idempotencyInProgress();
    if (keyed.state === 'done') {
      if (keyed.answer === undefined) throw idempotencyConflict();
      return respond(keyed.answer, true);
    }
    return await keyed.write(async (committed) => {
      await refuseEncrypted(caller);
      for (let attempt = 0; attempt < MAX_KV_UPDATE_ATTEMPTS; attempt += 1) {
        const before = await readRows(caller.services.readStored);
        if (keyed.enabled && await caller.services.readStored(update.resource, id, namespace) !== null) {
          throw new ApiProblem(409, 'idempotency_conflict',
            'The record this Idempotency-Key created is already saved; use a new key to create another.');
        }
        const replayed = keyed.enabled ? answerFrom(before) : null;
        if (replayed !== null) {
          await committed(replayed);
          return respond(replayed, true);
        }
        const values = update.plan(before.map((row) => row?.value), id);
        const payloads = await Promise.all(update.keys.map(async (key, index) => ({
          resource: 'kv',
          version: 1,
          operation: before[index] === null ? 'insert' : 'replace',
          id: kvId(key),
          record: { value: values[index] },
          ...(keyed.enabled ? { ...keyed.mutation, mutationId: await sha256Hex(`${String(keyed.mutation.mutationId)}\n${index}`) } : {})
        })));
        let changed = false;
        const unchanged = async (transaction: StartingTransaction) => {
          for (const key of update.keys) await transaction.lock('kv', kvId(key), namespace);
          changed = differs(await readRows(transaction.read), before);
          if (changed) throw new WriteRolledBack();
        };
        let written: WrittenSet;
        try {
          written = await mutateAll(app, caller, payloads, undefined, unchanged);
        } catch (error) {
          if (changed) continue;
          throw error;
        }
        if (!written.result.ok) {
          if (differs(await readRows(caller.services.readStored), before)) continue;
          throw mutationProblem(written.result, caller);
        }
        const answer = answerFrom(written.rows);
        if (answer === null) throw idempotencyConflict();
        await committed(answer);
        return respond(answer, written.result.deduped === true);
      }
      throw new ApiProblem(409, 'conflict', 'The stored values changed while this write ran; retry it.');
    }, async (progress) => progress !== undefined && (answerFrom(await readRows(caller.services.readStored)) ?? false));
  } catch (error) {
    return toProblem(error, services).toResponse();
  }
}

/**
 * The ids of a record set, random without a key. With one, the first id
 * derives from the key alone, so the key with another body meets it, and
 * every later id from the key, the body's fingerprint and the position, so
 * the stored set shows which body wrote it.
 */
async function recordSetIds(resource: string, keyed: KeyedWrite, size: number): Promise<string[]> {
  return Promise.all(Array.from({ length: size }, async (_, index) => {
    if (!keyed.enabled) return `${resourceIdPrefix(resource)}:${crypto.randomUUID()}`;
    return keyedId(resource, await sha256Hex(index === 0 ? `${keyed.key}\n0` : `${keyed.key}\n${keyed.fingerprint}\n${index}`));
  }));
}

/**
 * What storage shows about an earlier write with this key, read as stored
 * (removed records gone, trashed ones kept). `proven` when this body wrote
 * the set: a record after the first holds its id, which only this body
 * derives, or the first record (written in the same transaction) names one
 * of those ids. `reused` when another body did: the first record holds its
 * id without naming this body's records, or, with the first record gone,
 * records still point at its id where this body's records would. `none`
 * when nothing shows an earlier write.
 */
async function keyedProvenance(caller: Caller, resource: string, records: readonly Row[]): Promise<'proven' | 'reused' | 'none'> {
  const namespace = resolveAccountUserNamespace(caller.actorId);
  const ids = records.map((record) => String(record.id));
  const later = ids.slice(1);
  const stored = new Map((await caller.services.findStored(resource, [{ field: 'id', operator: 'in', value: ids }], namespace))
    .map((row) => [String(row.id), row]));
  const first = stored.get(ids[0]);
  if (later.some((id) => stored.has(id))) return 'proven';
  if (first !== undefined) {
    const named = canonicalJson(first);
    return later.some((id) => named.includes(JSON.stringify(id))) ? 'proven' : 'reused';
  }
  const links = new Set(records.slice(1).flatMap((record) => Object.keys(record).filter((name) => record[name] === ids[0])));
  for (const field of links) {
    if ((await caller.services.findStored(resource, [{ field, operator: 'eq', value: ids[0] }], namespace)).length > 0) return 'reused';
  }
  return 'none';
}

/** The records `write` builds for `ids`, checked to hold exactly those ids in order. */
function buildRecordSet(write: RecordSetWrite, ids: readonly string[]): Row[] {
  const records = write.build(ids);
  if (records.length !== ids.length || records.some((record, index) => record.id !== ids[index])) {
    throw new Error('A record set built records other than the ids it was given.');
  }
  return records;
}

/**
 * Reads a keyed set back for a replay of the body that wrote it: its visible
 * records in write order as they are now, projected as the create answer,
 * ones removed or trashed since left out. The set's first record must still
 * be visible, else `idempotency_conflict`. Null when no record of the set is
 * visible.
 */
async function replayKeyedRecordSet(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  ids: readonly string[]
): Promise<Row[] | null> {
  const rows = await readRecordSet(app, contract, caller, ids);
  if (rows.size === 0) return null;
  if (!rows.has(ids[0])) throw idempotencyConflict();
  return ids.flatMap((id) => {
    const row = rows.get(id);
    return row === undefined ? [] : [project(contract, row)];
  });
}

/**
 * Whether a stored row holds every field of a record a write built,
 * reference fields aside, which a DataFn read may leave out. Only a write's
 * in-transaction check uses it: a replay is authorized by the set's ids.
 */
function holdsRecord(references: ReadonlySet<string>, row: Row, record: Row): boolean {
  return Object.entries(record).every(([name, value]) =>
    references.has(name) || canonicalJson(row[name] ?? null) === canonicalJson(value ?? null));
}

/** The records of a set visible to this token, by id. */
async function readRecordSet(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  ids: readonly string[]
): Promise<Map<string, Row>> {
  const query = recordQuery(app, contract.resource, ids[0]);
  query.filters = { ...query.filters as Row, id: { in: [...ids] } };
  if ('limit' in query) query.limit = ids.length;
  const result = await run<QueryResult>(() => caller.executor.query(query, caller.context), 'read', caller.services);
  return new Map(result.data.filter((row) => ids.includes(String(row.id))).map((row) => [String(row.id), row]));
}

/** Reads the record a finished keyed create wrote. */
async function keyedRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  id: string
): Promise<Row> {
  try {
    return await getRecord(app, contract, caller, id);
  } catch (error) {
    if (error instanceof ApiProblem && error.status === 404) throw idempotencyConflict();
    throw error;
  }
}

/**
 * A keyed create whose id already exists replays only when the stored record
 * still holds every field of this body; otherwise the key was used for
 * another body.
 */
async function matchKeyedRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  id: string,
  body: Row
): Promise<Row> {
  const stored = await keyedRecord(app, contract, caller, id);
  const matches = Object.entries(body).every(([name, value]) =>
    canonicalJson(stored[name] ?? null) === canonicalJson(serializeField(resolveApiField(contract.resource, name), value)));
  if (!matches) throw idempotencyKeyReused();
  return stored;
}

/**
 * The visible record this body's keyed create stored, or null when storage
 * does not prove it: no record with the keyed id is visible, or it no longer
 * holds exactly this body (an edit since, or another body's write, such as
 * one that set a field this body leaves out). Unlike `matchKeyedRecord`'s
 * id-conflict replay, a field this body leaves out must be unset or hold its
 * schema default, so a body that only a subset of the record matches never
 * replays or settles a claim on it.
 */
async function storedKeyedRecord(
  app: InterfaceApp,
  contract: InterfaceResourceContract,
  caller: Caller,
  id: string,
  body: Row
): Promise<Row | null> {
  let stored: Row;
  try {
    stored = await matchKeyedRecord(app, contract, caller, id, body);
  } catch (error) {
    if (error instanceof ApiProblem && (error.code === 'idempotency_conflict' || error.code === 'idempotency_key_reused')) return null;
    throw error;
  }
  const omitted = (contract.create || []).filter((name) => !(name in body));
  return omitted.every((name) => unsetField(contract.resource, name, stored[name])) ? stored : null;
}

/** Whether a stored value is what a create that leaves the field out stores: nothing, or the field's schema default. */
function unsetField(resource: string, name: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  const declared = (nucleumDatafnSchema.resources.find((entry) => entry.name === resource)?.fields as
    readonly { name: string; default?: unknown }[] | undefined)?.find((field) => field.name === name);
  return declared?.default !== undefined &&
    canonicalJson(value) === canonicalJson(serializeField(resolveApiField(resource, name), declared.default));
}

function isIdConflict(result: MutationResult): boolean {
  return result.errors?.some((error) => error.code === 'CONFLICT' && (error.path === undefined || error.path === 'id')) === true;
}

/** DataFn reports an update guard the stored row no longer meets as a conflict on `if`. */
function isGuardFailure(result: MutationResult): boolean {
  return result.errors?.some((error) => error.code === 'CONFLICT' && error.path === 'if') === true;
}

/**
 * Refuses a write to an account with end-to-end encryption on. Its apps
 * encrypt record content before it reaches the server, so a plaintext v1
 * write would replace encrypted content and reach the search index. The
 * check reads the namespace's encryption setting before anything is stored.
 */
async function refuseEncrypted(caller: Caller): Promise<void> {
  const settings = await caller.services.readStored('kv', E2EE_SETTINGS_ID, resolveAccountUserNamespace(caller.actorId));
  if (encryptionEnabled(settings)) throw encryptedProblem();
}

function encryptedProblem(): ApiProblem {
  return new ApiProblem(409, 'end_to_end_encrypted',
    'This account uses end-to-end encryption, and v1 writes cannot encrypt content yet.');
}

/** Whether a stored end-to-end encryption settings row turns encryption on. */
function encryptionEnabled(stored: Row | null): boolean {
  let settings = stored?.value;
  if (typeof settings === 'string') {
    try {
      settings = JSON.parse(settings);
    } catch {
      settings = null;
    }
  }
  return typeof settings === 'object' && settings !== null && (settings as { enabled?: unknown }).enabled === true;
}

export function notVisible(contract: InterfaceResourceContract, id: string): ApiProblem {
  return new ApiProblem(404, 'not_found', `No ${contract.resource} ${id} is visible to this token.`);
}

/** A write's outcome and the record it stored, read back in its transaction. */
interface Written {
  result: MutationResult;
  /** Null when the write failed or the stored record is not visible to this token. */
  row: Row | null;
}

/** A multi-mutation write's outcome and the records it stored, in the order of its mutations. */
interface WrittenSet {
  result: MutationResult;
  /** Empty when the write failed; null for a stored record not visible to this token. */
  rows: (Row | null)[];
}

interface TransactResult {
  ok?: boolean;
  results?: unknown[];
}

/**
 * How far a caller's latest write got. `in_doubt` from its DataFn call
 * while it may have committed: DataFn reported it committed, or it failed
 * after its in-transaction check passed (the check runs inside each sync
 * transaction just before COMMIT, so a commit whose acknowledgement was lost
 * fails so). `dispatched` once it reached DataFn and stored nothing: DataFn
 * answered with a failed result, the check rolled it back, or it failed
 * before any transaction reached the check (DataFn's own refusal, or a
 * transaction that never opened). No entry: it never reached DataFn.
 */
type WriteProgress = 'dispatched' | 'in_doubt';
const writeProgress = new WeakMap<Caller, WriteProgress>();

/**
 * Thrown inside a write's transaction to roll it back. Its message quotes
 * nothing stored, and it never reads as an unsupported feature, which would
 * make DataFn retry the write outside the transaction.
 */
class WriteRolledBack extends Error {
  constructor() {
    super('v1 write rolled back by its in-transaction check');
    this.name = 'WriteRolledBack';
  }
}

/** A record set's write rolled back because its ids did not all hold the records it built. */
class RecordSetRejected extends Error {
  /**
   * @param used Whether the check saw that the set's ids were written before
   * this write: a row another write left (stored before this write, or
   * trashed), or no row at all, which only a replayed (deduped) step leaves.
   * A visible row this write stored that does not hold its record is this
   * write's own failed readback, not a sign of an earlier write.
   */
  constructor(readonly used: boolean) {
    super('v1 record set rolled back by its in-transaction check');
    this.name = 'RecordSetRejected';
  }
}

/**
 * Runs one mutation in a DataFn transact call, as `mutateAll` runs several,
 * and reads back the record it wrote.
 */
async function mutate(app: InterfaceApp, caller: Caller, payload: Row): Promise<Written> {
  const { result, rows } = await mutateAll(app, caller, [payload]);
  return { result, row: rows[0] ?? null };
}

/**
 * Runs mutations of one resource as the steps of one DataFn transact call,
 * whose one rate-limit and authorization check runs before anything is
 * stored and which stores every step or none. Inside the same database
 * transaction, after the mutations, it checks the namespace's end-to-end
 * encryption setting again (turned on since the route's check: the write
 * rolls back and answers 409) and reads each written row by id, so the
 * answer and the index hold exactly this write's revisions. A query step in
 * the transact call would load every row of the resource (DataFn pushes no
 * filter down there). A failed mutation comes back as the failed step's
 * result; other failures, a failed readback included (it rolls the write
 * back), come back as problems. DataFn sees a denied authorization when a
 * token is refused. The original OAuth problem carries the bearer challenge.
 *
 * With `holds`, the mutations are a set that commits only whole: the check
 * also rolls the write back, and it throws `RecordSetRejected`, unless every
 * id holds a visible row that `holds` accepts for its mutation and that this
 * write stored (created no earlier than the transact call started), so a
 * set commits only when this token reads all of it back as this write's
 * rows. DataFn retries a transact call one step at a time when its
 * transaction fails as unsupported, and the check then runs after one step
 * alone: the rest of the set is either missing or left by an earlier write,
 * so no step of a set commits on its own.
 *
 * `begin` runs in the same database transaction before the mutations; when it
 * throws, nothing is written.
 */
async function mutateAll(
  app: InterfaceApp,
  caller: Caller,
  payloads: readonly Row[],
  holds?: (stored: Row, index: number) => boolean,
  begin?: (transaction: StartingTransaction) => Promise<void>
): Promise<WrittenSet> {
  const namespace = resolveAccountUserNamespace(caller.actorId);
  const inTransaction: {
    checked: boolean;
    encrypted: boolean;
    rejected: boolean;
    used: boolean;
    failure?: unknown;
    rows: (Row | null)[];
  } = { checked: false, encrypted: false, rejected: false, used: false, rows: [] };
  const check = async (transaction: StoredTransaction) => {
    try {
      if (encryptionEnabled(await transaction.read('kv', E2EE_SETTINGS_ID, namespace))) {
        inTransaction.encrypted = true;
      } else {
        const stored: (Row | null)[] = [];
        for (const payload of payloads) {
          stored.push(await transaction.read(payload.resource as string, payload.id as string, namespace));
        }
        const rows = stored.map((row, index) => visibleRow(app, payloads[index].resource as string, row));
        const accepted = stored.map((row, index) => row !== null && rows[index] !== null &&
          (holds === undefined || (holds(row, index) && writtenSince(row, started))));
        if (holds && !accepted.every(Boolean)) {
          inTransaction.rejected = true;
          inTransaction.used = stored.every((row) => row === null) ||
            stored.some((row, index) => row !== null && (rows[index] === null || !writtenSince(row, started)));
        } else {
          inTransaction.rows = rows;
          inTransaction.checked = true;
          return;
        }
      }
    } catch (error) {
      inTransaction.failure = error;
    }
    throw new WriteRolledBack();
  };
  const settle = () => {
    if (!inTransaction.encrypted && inTransaction.failure === undefined && !inTransaction.rejected) return;
    // The in-transaction check rolled the write back, so nothing of it committed.
    writeProgress.set(caller, 'dispatched');
    if (inTransaction.encrypted) throw encryptedProblem();
    if (inTransaction.failure !== undefined) {
      caller.services.logError?.('v1 API write readback failed; the write was rolled back', failureSummary(inTransaction.failure));
      throw new ApiProblem(500, 'internal', 'The request could not be completed.');
    }
    // Whether DataFn reports the rolled-back step as thrown or as a failed result.
    throw new RecordSetRejected(inTransaction.used);
  };
  let response: TransactResult;
  // DataFn stamps an inserted row's `createdAt` with this process's clock.
  const started = Date.now();
  writeProgress.set(caller, 'in_doubt');
  try {
    response = await run(() => caller.services.inWriteTransaction(check, async () => {
      try {
        return await caller.executor.transact({ steps: payloads.map((mutation) => ({ mutation })) }, caller.context) as TransactResult;
      } catch (error) {
        if (error instanceof DatafnExecutorError && error.code === 'CONFLICT') {
          const path = (error.details as { path?: unknown } | undefined)?.path;
          const failed: MutationResult = {
            ok: false,
            errors: [{ code: 'CONFLICT', message: error.message, path: typeof path === 'string' ? path : undefined }]
          };
          return { ok: false, results: [failed] } satisfies TransactResult;
        }
        const failure = oauthWrites.get(caller.context.request)?.failure;
        throw failure ? failure.cause : error;
      }
    }, begin), 'write', caller.services);
  } catch (error) {
    settle();
    // No transaction reached its COMMIT without passing the check first.
    if (!inTransaction.checked) writeProgress.set(caller, 'dispatched');
    throw error;
  }
  settle();
  const steps = Array.isArray(response.results) ? response.results : [];
  const failed = steps.find((step) => !isMutationResult(step) || (!step.ok && step.rolledBack !== true));
  if (failed !== undefined || steps.length !== payloads.length) {
    // DataFn stores every step or none, and reported this one failed.
    writeProgress.set(caller, 'dispatched');
    const result = isMutationResult(failed)
      ? failed
      : { ok: false, errors: [{ code: 'INTERNAL', message: 'DataFn returned no mutation result.' }] };
    return { result, rows: [] };
  }
  // DataFn runs every successful transact mutation, a replay included, in one transaction.
  if (!inTransaction.checked) throw new Error('v1 write finished without its in-transaction check');
  const results = steps as MutationResult[];
  return {
    result: { ok: true, deduped: results.every((step) => step.deduped === true) },
    rows: inTransaction.rows
  };
}

/**
 * Whether a row was created no earlier than `started`: DataFn's timestamps
 * capability sets `createdAt` to the insert's time, which a SQL database
 * may return as a numeric string. A row without a readable time proves
 * nothing.
 */
function writtenSince(row: Row, started: number): boolean {
  const time = timeOf(row.createdAt);
  return Number.isFinite(time) && time >= started;
}

/** A stored DataFn time in milliseconds, or NaN when it is not one. */
function timeOf(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' || typeof value === 'bigint' || (typeof value === 'string' && /^\d+$/.test(value))) return Number(value);
  return Number.NaN;
}

/**
 * A row with a space's items filtered as this token's DataFn read filters
 * them. Other resources come back unchanged. A write's answer takes the
 * committed revision's items, filtered after the commit (and after the
 * index update, which a failed lookup here must not skip), so those
 * lookups never run while the write holds its row.
 */
async function withScopedItems(
  app: InterfaceApp,
  caller: Caller,
  resource: string,
  row: Row
): Promise<Row> {
  if (resolveInterfaceSharedFilter(app, resource as InterfaceExposedResource)?.kind !== 'items') return row;
  const namespace = resolveAccountUserNamespace(caller.actorId);
  const body = { ok: true, result: { data: [row] } };
  const filtered = await filterScopedResponseBody(
    'query',
    { resource, version: 1 },
    body,
    resolveAppScopeAccess(caller.context.session ?? { scopes: [] }).read,
    { findMany: (model, where) => caller.services.findStored(model, where, namespace) },
    nucleumDatafnSchema
  ) as typeof body;
  return filtered.result.data[0] ?? row;
}

/**
 * A row as a DataFn read in this app shows it: null when it is missing,
 * trashed or holds a type outside this app's view. A KV row stays as it is:
 * no app exposes one, and DataFn's key allowlist decides who may write it.
 */
function visibleRow(app: InterfaceApp, resource: string, row: Row | null): Row | null {
  if (resource === 'kv') return row;
  if (!row || (hasCapability(resource, 'trash') && row.trashedAt != null)) return null;
  const shared = resolveInterfaceSharedFilter(app, resource as InterfaceExposedResource);
  const visible = resolveInterfaceVisibleTypes(app);
  if (shared?.kind === 'field' && visible !== 'all' && !visible.includes(String(row.resource))) return null;
  // As a DataFn read does: an unset optional field the schema keeps non-null reads as absent.
  const schema = nucleumDatafnSchema.resources.find((entry) => entry.name === resource) as DatafnResourceSchema | undefined;
  return stripNullsForNonNullableFields(row, schema);
}

/**
 * Indexes the records a v1 write committed. DataFn's ordinary mutation route
 * indexes the stored record after its write, but its transact call does not,
 * so the API does the same with the sync server's provider and namespace.
 * As in DataFn, a failed index update is logged and does not fail the write.
 */
async function indexWritten(caller: Caller, resource: string, ...stored: Row[]): Promise<void> {
  const index = caller.services.getSearchIndex?.();
  if (!index) return;
  try {
    await index.provider.updateIndices({
      resource,
      records: stored.map((row) => ({
        ...row,
        __ns: resolveAccountUserNamespace(caller.actorId),
        ...(index.regionId ? { __region: index.regionId } : {})
      })),
      operation: 'upsert'
    });
  } catch (error) {
    caller.services.logError?.('v1 API search index update failed; the write stands', failureSummary(error));
  }
}

/** How many passes a replay makes, each ending on a read, before its final reconciliation. */
const REPLAY_INDEX_PASSES = 3;

/** The search index a replay updates, and the set and namespace it updates. */
interface ReplayIndexing {
  app: InterfaceApp;
  index: NonNullable<ReturnType<NonNullable<InterfaceApiServices['getSearchIndex']>>>;
  caller: Caller;
  resource: string;
  namespace: string;
  ids: readonly string[];
  tagged: (row: Row) => Row;
}

/**
 * Brings the search index up to the stored rows of a replayed record set.
 * A replay reads its rows outside any write, so a delete, trash or edit may
 * commit, and update the index, between that read and the replay's index
 * update. Each pass reads the set's ids as stored (reference fields
 * included, which a DataFn query leaves out), upserts each visible row that
 * differs from what this replay last sent, and removes the document of each
 * id that is missing or trashed. It stops when a pass's read finds nothing
 * to change: a change that commits after that read updates the index
 * itself, after this replay's updates. When `REPLAY_INDEX_PASSES` passes
 * all made changes, one more read reconciles the index the same way, with
 * no read after it, and its ids are logged as possibly stale. A row of a
 * type outside this app's view is left as the index holds it, since the
 * index serves every app of the account. Nothing is indexed while the
 * account has end-to-end encryption on, whose apps index their own
 * encrypted content: the setting is read through `stillUnencrypted` before
 * each pass and after each upsert, whether the upsert succeeded or failed,
 * since a bulk upsert that fails may still have stored some of its
 * documents. A keyed retry refused for encryption runs it too, so the
 * removal an earlier replay could not complete is completed whatever path
 * the retry takes. When an upsert fails while encryption stays off, no
 * later pass reads the set again, so the pass first re-reads its missing
 * and trashed ids (`stillRemoved`), removes the documents of those still
 * missing or trashed, and stops. As in `indexWritten`, a failed update is
 * logged and does not fail the answer.
 */
async function indexReplayedSet(
  app: InterfaceApp,
  caller: Caller,
  resource: string,
  ids: readonly string[]
): Promise<void> {
  const index = caller.services.getSearchIndex?.();
  if (!index) return;
  const namespace = resolveAccountUserNamespace(caller.actorId);
  const replay: ReplayIndexing = {
    app, index, caller, resource, namespace, ids,
    tagged: (row) => ({ ...row, __ns: namespace, ...(index.regionId ? { __region: index.regionId } : {}) })
  };
  const sent = new Map<string, string>();
  const upserted = new Set<string>();
  try {
    for (let pass = 0; pass <= REPLAY_INDEX_PASSES; pass += 1) {
      if (!(await stillUnencrypted(replay, sent, upserted))) return;
      const { upserts, removals } = await replayChanges(replay, sent);
      if (upserts.length === 0 && removals.length === 0) return;
      let applied = true;
      if (upserts.length > 0) {
        for (const row of upserts) upserted.add(String(row.id));
        applied = await index.provider.updateIndices({ resource, records: upserts.map(replay.tagged), operation: 'upsert' })
          .then(() => true, (error: unknown) => {
            caller.services.logError?.('v1 API search index update failed; the write stands', failureSummary(error));
            return false;
          });
        if (!(await stillUnencrypted(replay, sent, upserted))) return;
      }
      const due = applied ? removals : await stillRemoved(replay, sent, removals);
      if (due.length > 0) await index.provider.updateIndices({ resource, records: due.map(replay.tagged), operation: 'delete' });
      if (!applied) return;
      if (pass === REPLAY_INDEX_PASSES) {
        const stale = [...upserts, ...removals].map((row) => String(row.id)).join(', ');
        caller.services.logError?.(`v1 API search index may be stale for ${stale} after the replay pass limit`, {});
      }
    }
  } catch (error) {
    caller.services.logError?.('v1 API search index update failed; the write stands', failureSummary(error));
  }
}

/**
 * One replay pass's read: the visible rows that differ from what this
 * replay last sent, and the ids missing or trashed since. `sent` records
 * the document of each id, or that it was removed.
 */
async function replayChanges(
  replay: ReplayIndexing,
  sent: Map<string, string>
): Promise<{ upserts: Row[]; removals: Row[] }> {
  const removed = '';
  const stored = await storedById(replay, replay.ids);
  const upserts: Row[] = [];
  const removals: Row[] = [];
  for (const id of replay.ids) {
    const row = stored.get(id);
    if (!row || (hasCapability(replay.resource, 'trash') && row.trashedAt != null)) {
      if (sent.get(id) !== removed) removals.push({ id });
      sent.set(id, removed);
      continue;
    }
    const visible = visibleRow(replay.app, replay.resource, row);
    if (visible === null) continue;
    const document = canonicalJson(visible);
    if (sent.get(id) !== document) upserts.push(visible);
    sent.set(id, document);
  }
  return { upserts, removals };
}

/**
 * The removals of a pass whose upsert failed that a fresh stored read still
 * shows missing or trashed, so a row restored or re-created during that
 * upsert keeps the document its own write indexed. `sent` forgets the ids
 * that came back. If the read fails, nothing is removed and it is logged.
 */
async function stillRemoved(replay: ReplayIndexing, sent: Map<string, string>, removals: readonly Row[]): Promise<Row[]> {
  if (removals.length === 0) return [];
  try {
    const stored = await storedById(replay, removals.map((row) => String(row.id)));
    const back = removals.filter((row) => {
      const found = stored.get(String(row.id));
      return found !== undefined && !(hasCapability(replay.resource, 'trash') && found.trashedAt != null);
    });
    for (const row of back) sent.delete(String(row.id));
    return removals.filter((row) => !back.includes(row));
  } catch (error) {
    replay.caller.services.logError?.('v1 API search index removal read failed; nothing is removed', failureSummary(error));
    return [];
  }
}

/** The stored rows of these ids, trashed ones included, by id. */
async function storedById(replay: ReplayIndexing, ids: readonly string[]): Promise<Map<string, Row>> {
  const rows = await replay.caller.services.findStored(replay.resource, [{ field: 'id', operator: 'in', value: [...ids] }], replay.namespace);
  return new Map(rows.map((row) => [String(row.id), row]));
}

/**
 * Reads the account's end-to-end encryption setting for a replay that is
 * indexing, and returns whether it is off. Otherwise the replay must stop,
 * and it removes documents it may remove. With encryption on: every
 * document this replay upserted, whatever happened to its row since, as
 * its plaintext may have landed last; and, from a fresh stored read, that
 * of every other id of the set whose row is missing, trashed or unedited
 * (`retractable`), so a later replay completes a removal an earlier one
 * could not. With the setting unreadable: only the documents of ids this
 * replay upserted whose fresh stored row is missing, trashed, or still the
 * revision it sent (`sent`), never one a newer write indexed; if that read
 * fails, nothing. Each failure is logged and none is thrown.
 */
async function stillUnencrypted(
  replay: ReplayIndexing,
  sent: ReadonlyMap<string, string>,
  upserted: ReadonlySet<string>
): Promise<boolean> {
  const { caller, resource } = replay;
  const log = (message: string, error: unknown) => caller.services.logError?.(message, failureSummary(error));
  let encryption: 'on' | 'off' | 'unread';
  try {
    encryption = encryptionEnabled(await caller.services.readStored('kv', E2EE_SETTINGS_ID, replay.namespace)) ? 'on' : 'off';
  } catch (error) {
    log('v1 API encryption setting read failed; the replayed documents no newer write replaced are removed', error);
    encryption = 'unread';
  }
  if (encryption === 'off') return true;
  const retractions = new Set(encryption === 'on' ? upserted : []);
  const candidates = encryption === 'on' ? replay.ids.filter((id) => !upserted.has(id)) : [...upserted];
  try {
    const stored = candidates.length > 0 ? await storedById(replay, candidates) : new Map<string, Row>();
    for (const id of candidates) {
      const row = stored.get(id);
      const document = sent.get(id);
      if (retractable(resource, row) || (row && document !== undefined && sentRevision(replay, row) === document)) retractions.add(id);
    }
  } catch (error) {
    log('v1 API search index cleanup read failed; replayed documents may remain', error);
  }
  if (retractions.size > 0) {
    try {
      await replay.index.provider.updateIndices({ resource, records: [...retractions].map((id) => replay.tagged({ id })), operation: 'delete' });
    } catch (error) {
      log('v1 API search index cleanup failed; replayed documents may remain', error);
    }
  }
  return false;
}

/** The document a replay would send for a stored row, as `replayChanges` records it in `sent`. */
function sentRevision(replay: ReplayIndexing, row: Row): string | undefined {
  const visible = visibleRow(replay.app, replay.resource, row);
  return visible === null ? undefined : canonicalJson(visible);
}

/**
 * Whether a replay may remove the search document of a set's row it did
 * not upsert, read fresh: the row is missing or trashed, or still the
 * revision the set inserted. DataFn's timestamps capability gives an
 * insert one time for `createdAt` and `updatedAt` and moves `updatedAt` on
 * every later write, so an edited row keeps the document its own write
 * indexed. An edit in the insert's millisecond reads as unedited.
 */
function retractable(resource: string, row: Row | undefined): boolean {
  if (!row || (hasCapability(resource, 'trash') && row.trashedAt != null)) return true;
  const created = timeOf(row.createdAt);
  return Number.isFinite(created) && created === timeOf(row.updatedAt);
}

/**
 * Before a keyed retry is refused for encryption, removes the documents an
 * earlier replay of the same body could not (see `stillUnencrypted`), so
 * the retry completes that cleanup whatever path it takes. It only removes
 * documents, and only when this body's set is stored (`keyedProvenance`);
 * a fresh key or another body changes nothing.
 */
async function retractRefusedSet(app: InterfaceApp, caller: Caller, resource: string, records: readonly Row[]): Promise<void> {
  const index = caller.services.getSearchIndex?.();
  if (!index) return;
  try {
    if (await keyedProvenance(caller, resource, records) !== 'proven') return;
  } catch (error) {
    caller.services.logError?.('v1 API search index cleanup read failed; replayed documents may remain', failureSummary(error));
    return;
  }
  const namespace = resolveAccountUserNamespace(caller.actorId);
  await stillUnencrypted({
    app, index, caller, resource, namespace, ids: records.map((record) => String(record.id)),
    tagged: (row) => ({ ...row, __ns: namespace, ...(index.regionId ? { __region: index.regionId } : {}) })
  }, new Map(), new Set());
}

function isMutationResult(value: unknown): value is MutationResult {
  return typeof value === 'object' && value !== null && typeof (value as MutationResult).ok === 'boolean';
}

/** A write of a completion rule's `checked` field also sets its `completedAt`. */
function applyDerivedFields(contract: InterfaceResourceContract, record: Row): void {
  for (const rule of contract.derived ?? []) {
    if (rule.kind === 'completion' && rule.checked in record) {
      record[rule.completedAt] = record[rule.checked] === true ? Date.now() : null;
    }
  }
}

async function search(
  searchable: string[],
  caller: Caller,
  ctx: RouteContext
): Promise<Response> {
  const params = ctx.query;
  for (const name of new Set(params.keys())) {
    if (!['q', 'resource', 'limit'].includes(name)) throw parameterProblem(name, `Unknown query parameter ${name}.`);
    if (params.getAll(name).length > 1) throw parameterProblem(name, `${name} may be given once.`);
  }
  const text = params.get('q')?.trim() ?? '';
  if (text.length === 0 || text.length > 256) throw parameterProblem('q', 'q must hold 1 to 256 characters.');
  const resource = params.get('resource');
  if (resource !== null && !searchable.includes(resource)) {
    throw parameterProblem('resource', `resource must be one of ${searchable.join(', ')}.`);
  }
  const limit = parseLimit(params.get('limit'), DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
  const result = await run<{ results: SearchHit[] }>(() => caller.executor.search({
    query: text,
    resources: resource ? [resource] : searchable,
    limit
  }, caller.context), 'read', caller.services);
  const data = result.results
    .filter((hit) => searchable.includes(hit.resource))
    .map((hit) => ({
      resource: hit.resource,
      id: hit.id,
      score: hit.score,
      record: project(interfaceResources[hit.resource as InterfaceExposedResource], { id: hit.id, ...hit.data })
    }));
  return Response.json({ data });
}

/**
 * Keeps a row's contract fields. Queries send no `select`: DataFn reads a
 * selected relation field (such as `typeToExtend`) as a relation expansion,
 * which app-scoped tokens may not make, while unselected rows carry its id.
 */
function project(contract: InterfaceResourceContract, row: Row): Row {
  return Object.fromEntries(contract.fields.filter((name) => row[name] !== undefined)
    .map((name) => [name, serializeField(resolveApiField(contract.resource, name), row[name])]));
}

/**
 * Serializes numbers as JSON numbers. PostgreSQL `numeric` columns reach
 * DataFn as strings and `bigint` ones may arrive as bigints.
 */
export function serializeField(field: ApiField, value: unknown): unknown {
  if (field.kind !== 'number' && field.kind !== 'integer') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  return value;
}

function resourceIdPrefix(resource: string): string {
  const declared = nucleumDatafnSchema.resources.find((entry) => entry.name === resource) as
    { idPrefix?: string } | undefined;
  return declared?.idPrefix ?? resource;
}

function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (raw === null) return fallback;
  const limit = Number(raw);
  if (!/^\d+$/.test(raw) || limit < 1 || limit > max) {
    throw parameterProblem('limit', `limit must be a whole number from 1 to ${max}.`);
  }
  return limit;
}

function encodeCursor(cursor: Cursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes a cursor, which must come from a page with the same sort. */
function decodeCursor(raw: string, sort: string, field: ApiField): Cursor {
  const invalid = parameterProblem('cursor', 'cursor is not a nextCursor of this list with this sort.');
  let decoded: unknown;
  try {
    if (!/^[\w-]+$/.test(raw)) throw invalid;
    const binary = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch {
    throw invalid;
  }
  const cursor = decoded as Partial<Cursor> | null;
  if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor) || cursor.sort !== sort ||
    typeof cursor.id !== 'string' || cursor.id.length === 0 || !('value' in cursor) ||
    Object.keys(cursor).some((key) => !['sort', 'value', 'id'].includes(key))) {
    throw invalid;
  }
  // A value of another kind would reach the database as a bad comparison.
  const value = cursorValue(field, cursor.value);
  if (value === undefined) throw invalid;
  return { sort, value, id: cursor.id };
}

async function readBody(ctx: RouteContext): Promise<unknown> {
  try {
    return await ctx.json();
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 413) {
      throw bodyTooLargeProblem();
    }
    throw invalidJsonProblem();
  }
}

/** The v1 API's 413 answer to a body over `MAX_BODY_BYTES`. */
export function bodyTooLargeProblem(): ApiProblem {
  return new ApiProblem(413, 'body_too_large', `The body may hold at most ${MAX_BODY_BYTES} bytes.`);
}

/** The v1 API's 400 answer to a body that cannot be read as JSON. */
export function invalidJsonProblem(): ApiProblem {
  return new ApiProblem(400, 'invalid_json', 'The body must be JSON.');
}

type KeyState = 'new' | 'in_progress' | 'done';

interface KeyedWrite {
  enabled: boolean;
  /** Digest of the caller, app, operation, target and key; empty without a key. */
  key: string;
  /** Digest of the body the key is bound to; empty without a key. */
  fingerprint: string;
  /** DataFn's replay identity: the scoped key and the body. */
  mutation: Row;
  /**
   * `done` when a request with this key and body already wrote, and
   * `in_progress` while one is still writing; `new` otherwise.
   */
  state: KeyState;
  /** The answer a `done` key was settled with, for a write that kept one. */
  answer?: string;
  /**
   * Runs the write. `perform` calls `committed` as soon as its mutation is
   * stored (before reading the record back), which binds the key to this
   * body for the replay window (settling this request's claim). A failure
   * before that frees the claim this request holds. A write that passes
   * `stored` settles it instead when `stored` (given how far this request's
   * own write got) finds this body's write under the key (this request's, or
   * an overlapping one's), and keeps it bound to lapse while its own write
   * may have committed (see `writeProgress`), whatever answer the request
   * then gives. A settled key is never freed. A write whose first answer
   * storage cannot give again later passes it, as JSON, to `committed` (or
   * returns it from `stored`), and a repeat finds it in `answer`.
   */
  write(
    perform: (committed: (answer?: string) => Promise<void>) => Promise<Response>,
    stored?: (progress: WriteProgress | undefined) => Promise<boolean | string>
  ): Promise<Response>;
}

/** A claim written before ApiFn's protocol, read during the switch's compatibility window. */
interface KeyClaim {
  fingerprint: string;
  state: 'pending' | 'done';
}

/**
 * Scopes an `Idempotency-Key` to the token's account, this app, the matched
 * operation and its target (the decoded record id, not the raw path), and
 * binds it to the body. DataFn replays a repeated write by its mutation id,
 * which covers both, so another account or another body never replays this
 * write. ApiFn's request idempotency claims the key in the idempotency store:
 * it refuses the key with another body, answers a settled key without
 * writing again, and shows a key still being written. Every claim write
 * replaces the record only at the version it read, so a holder whose claim
 * was replaced can neither settle nor free the newer claim.
 *
 * A lapsed key (its holder outlived its lease without settling: a lost
 * process, or a write slower than the lease) may have committed, which
 * ApiFn's `"none"` recovery cannot tell, so it answers 409 with the claim's
 * `Retry-After` here, before any handler reads storage or writes: no replay
 * from stored evidence and no write under a claim this request does not hold.
 *
 * Interim contract (owner decisions 2026-11-29 and 2026-11-30, TIDY-688):
 * until TIDY-687 couples replay to DataFn's transaction receipts and fences
 * writes by the claim (recovering or taking over a lapsed key), an update
 * that throws before committing frees its claim, while a create or record
 * set keeps it after an ambiguous failure (settled when storage shows
 * its keyed write); overlapping keyed creates stay one write through their
 * keyed id. A durable claim store for Node and evicting released claims are
 * deferred to TIDY-689.
 */
async function idempotency(
  app: InterfaceApp,
  value: string | null,
  caller: Caller,
  body: Row,
  target: string[],
  status: number
): Promise<KeyedWrite> {
  const noClaim: KeyedWrite['write'] = (perform) => perform(async () => undefined);
  if (value === null) {
    return { enabled: false, key: '', fingerprint: '', mutation: {}, state: 'new', write: noClaim };
  }
  if (!IDEMPOTENCY_KEY.test(value)) throw invalidIdempotencyKey();
  const key = await scopedKey(caller.actorId, app, target, value);
  const fingerprint = await sha256Hex(canonicalJson(body));
  const mutation = { clientId: `v1-${app}`, mutationId: await sha256Hex(`${key}\n${fingerprint}`) };
  const keyed = (state: KeyState, write = noClaim): KeyedWrite => ({ enabled: true, key, fingerprint, mutation, state, write });
  const kv = caller.services.idempotencyStore;
  if (!kv) return keyed('new');
  const legacy = await legacyKeyState(kv, key, fingerprint);
  if (legacy) return keyed(legacy);
  const requests = createRequestIdempotency({
    store: claimStore(kv),
    leaseMs: IDEMPOTENCY_LEASE_MS,
    retentionMs: IDEMPOTENCY_RETENTION_MS
  });
  const claimed = await requests.claim({
    scope: { principal: caller.actorId, tenant: app, operation: target[0], target: JSON.stringify(target.slice(1)) },
    key: value,
    // The body's canonical digest binds the key to the body as the keyed ids
    // and DataFn mutation id do, for any JSON the route accepts.
    body: fingerprint
  });
  switch (claimed.outcome) {
    case 'invalid_key': throw invalidIdempotencyKey();
    case 'conflict': throw idempotencyKeyReused();
    case 'replay': return { ...keyed('done'), answer: claimed.response.body };
    case 'in_progress': return keyed('in_progress');
    case 'indeterminate': throw lapsedKeyInProgress(claimed.retryAfterMs);
    case 'acquired': break;
  }
  const { token } = claimed;
  const logFailure = (error: unknown) => caller.services.logError?.('v1 idempotency key update failed', failureSummary(error));
  return keyed('new', async (perform, written) => {
    let stored = false;
    const committed = async (answer?: string) => {
      if (stored) return;
      stored = true;
      // A replay reads the record the keyed write stored, so the claim
      // records only that the write committed, never the record itself.
      const settled = await requests.settle(token, { status, ...(answer === undefined ? {} : { body: answer }) }).catch(logFailure);
      if (settled?.outcome === 'stale') caller.services.logError?.('v1 idempotency key settled after its claim was replaced', {});
    };
    writeProgress.delete(caller);
    try {
      return await perform(committed);
    } catch (error) {
      // A write that never stored frees only the claim this request holds;
      // once a write settles the key, it stays bound for the retention window.
      if (!stored) {
        // Only a write that reached DataFn and may have committed keeps the
        // claim; whatever answer replaced its failure (such as a reference
        // check's 422), the commit stays in doubt.
        const progress = writeProgress.get(caller);
        // An idempotency answer was read from the key's own evidence already.
        const answered = error instanceof ApiProblem && error.status < 500 && error.code.startsWith('idempotency_');
        // Storage may show this body's keyed write: this request's, or an
        // overlapping create's, which may commit before this request fails.
        const found = written && !answered
          ? await written(progress).catch((probe: unknown) => { logFailure(probe); return null; })
          : false;
        if (typeof found === 'string') await committed(found);
        else if (found === true) await committed();
        else if (progress !== 'in_doubt' || !written) await requests.release(token).catch(logFailure);
        // Otherwise the write may still commit: the claim stays bound to
        // this body and lapses, and a retry replays only what its keyed ids
        // show stored.
      }
      throw error;
    }
  });
}

/**
 * The state of a key claimed before ApiFn's protocol: such a claim keeps
 * answering as it did (another body is refused, a finished key replays, a
 * pending or unreadable one is still being written) until it expires. Null
 * when the key has no such claim. Nothing writes this shape any more, so the
 * Worker rolls out as a single version across the 24-hour window in which
 * such claims can still exist (owner decision 2026-11-29).
 */
async function legacyKeyState(kv: ConditionalKVStoreAdapter, key: string, fingerprint: string): Promise<KeyState | null> {
  const raw = await kv.get(`${LEGACY_CLAIM_PREFIX}${key}`);
  if (raw === null || raw === undefined) return null;
  const existing = parseClaim(raw);
  if (existing && existing.fingerprint !== fingerprint) throw idempotencyKeyReused();
  return existing?.state === 'done' ? 'done' : 'in_progress';
}

/**
 * ApiFn's claim records over the account's conditional KV store, one JSON
 * value per key. A record is written only through the store's atomic
 * `compareAndSet` against the exact value whose version was checked (or its
 * `setIfAbsent` when the key holds nothing), and expires with the record.
 */
function claimStore(kv: ConditionalKVStoreAdapter): IdempotencyStore {
  const compareAndSet = kv.compareAndSet?.bind(kv);
  if (!compareAndSet) throw new Error('The v1 idempotency store needs an atomic compareAndSet.');
  return {
    get: async (storeKey) => {
      const raw = await kv.get(`${CLAIM_PREFIX}${storeKey}`);
      // An empty value is the tombstone a deleted record leaves.
      return raw ? JSON.parse(raw) as IdempotencyRecord : null;
    },
    compareAndSet: async (storeKey, expectedVersion, next) => {
      const key = `${CLAIM_PREFIX}${storeKey}`;
      const raw = await kv.get(key);
      const version = raw ? (JSON.parse(raw) as Partial<IdempotencyRecord>).version : null;
      if (version !== expectedVersion) return false;
      const value = next === null ? '' : JSON.stringify(next);
      const ttlSeconds = Math.max(1, Math.ceil(((next?.expiresAt ?? Date.now()) - Date.now()) / 1000));
      if (raw === null || raw === undefined) return (await kv.setIfAbsent({ key, value, ttlSeconds })).inserted;
      return (await compareAndSet({ key, expected: raw, value, ttlSeconds })).updated;
    }
  };
}

/** The digest naming one `Idempotency-Key` of one account, app, operation and target. */
async function scopedKey(actorId: string, app: InterfaceApp, target: string[], value: string): Promise<string> {
  return sha256Hex(JSON.stringify([actorId, app, ...target, value]));
}

function keyedId(resource: string, key: string): string {
  return `${resourceIdPrefix(resource)}:${digestUuid(key)}`;
}

/** The id every create with this account's `Idempotency-Key` writes. */
export async function keyedCreateId(
  actorId: string,
  app: InterfaceApp,
  resource: string,
  value: string
): Promise<string> {
  return keyedId(resource, await scopedKey(actorId, app, ['create', resource], value));
}

function parseClaim(value: string | undefined): KeyClaim | null {
  if (value === undefined) return null;
  try {
    const claim = JSON.parse(value) as Partial<KeyClaim>;
    if (typeof claim.fingerprint === 'string' && (claim.state === 'pending' || claim.state === 'done')) {
      return claim as KeyClaim;
    }
  } catch {
    // An unreadable claim is treated as one still being written.
  }
  return null;
}

function invalidIdempotencyKey(): ApiProblem {
  return parameterProblem('Idempotency-Key', 'Idempotency-Key must be 1 to 255 visible ASCII characters.');
}

/** A lapsed key answers 409 until its claim ends: its holder's write may have committed. */
function lapsedKeyInProgress(retryAfterMs: number): ApiProblem {
  return new ApiProblem(409, 'idempotency_in_progress',
    'A request with this Idempotency-Key stopped before it was known to finish, and it may have applied; read the record before retrying, or retry with this key after Retry-After.',
    {}, { 'retry-after': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });
}

function idempotencyInProgress(): ApiProblem {
  return new ApiProblem(409, 'idempotency_in_progress',
    'A request with this Idempotency-Key is still being processed; retry shortly.', {}, { 'retry-after': '1' });
}

function idempotencyKeyReused(): ApiProblem {
  return new ApiProblem(422, 'idempotency_key_reused', 'This Idempotency-Key was already used with another body.');
}

function idempotencyConflict(): ApiProblem {
  return new ApiProblem(409, 'idempotency_conflict',
    'The record this Idempotency-Key created is no longer visible to this token.');
}

/** A UUID (RFC 9562 version 8) taken from a hex digest. */
function digestUuid(digest: string): string {
  const hex = digest.slice(0, 32).split('');
  hex[12] = '8';
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const text = hex.join('');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** JSON with object keys sorted, so equal values serialize alike. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    // Code-unit order, not locale order, so a body's fingerprint never depends on the runtime's locale.
    return `{${Object.keys(value).sort((a, b) => (a < b ? -1 : Number(a > b))).map((name) =>
      `${JSON.stringify(name)}:${canonicalJson((value as Row)[name])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function mutationProblem(result: MutationResult, caller: Caller): ApiProblem {
  const error = result.errors?.[0];
  return datafnProblem(undefined, error?.code, error?.message, 'write', caller.services);
}

async function run<T>(
  operation: () => Promise<T>,
  access: Access,
  services: InterfaceApiServices | undefined
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof DatafnExecutorError) {
      throw datafnProblem(error.status, error.code, error.message, access, services);
    }
    throw error;
  }
}

/** DataFn codes that describe the caller's input rather than a server failure. */
const CALLER_INPUT_CODES = new Set(['LIMIT_EXCEEDED', 'RELATION_RESTRICTED', 'DATAFN_PAYLOAD_TOO_LARGE']);

/**
 * Maps a DataFn failure to a problem, without exposing internal errors.
 * DataFn answers most failures, its own internal ones included, with HTTP
 * 400, so the code decides; the status counts only when there is no code.
 */
function datafnProblem(
  status: number | undefined,
  code: string | undefined,
  message: string | undefined,
  access: Access,
  services: InterfaceApiServices | undefined
): ApiProblem {
  const kind = code === undefined ? statusKind(status) : codeKind(code);
  switch (kind) {
    case 'not_found':
      return new ApiProblem(404, 'not_found', 'No record with that id is visible to this token.');
    case 'forbidden':
      return new ApiProblem(403, 'forbidden', 'This token may not reach that record.');
    case 'conflict':
      return new ApiProblem(409, 'conflict', message ?? 'The write conflicts with the stored record.');
    case 'rate_limited':
      return new ApiProblem(429, 'rate_limited', 'Too many requests; retry later.');
    case 'invalid':
      return access === 'write'
        ? validationProblem([{ pointer: '', detail: message ?? 'The write is invalid.' }])
        : new ApiProblem(400, 'invalid_request', message ?? 'The request is invalid.');
    default:
      // The message can quote stored content (a failed insert's values), so only the code is logged.
      services?.logError?.('v1 API DataFn request failed', { code, status });
      return new ApiProblem(500, 'internal', 'The request could not be completed.');
  }
}

type FailureKind = 'not_found' | 'forbidden' | 'conflict' | 'rate_limited' | 'invalid' | 'internal';

function codeKind(code: string): FailureKind {
  if (code === 'NOT_FOUND') return 'not_found';
  if (code === 'FORBIDDEN') return 'forbidden';
  if (code === 'CONFLICT') return 'conflict';
  if (code === 'RATE_LIMITED' || code === 'DATAFN_ROUTE_RATE_LIMITED') return 'rate_limited';
  if (code.startsWith('DFQL_') || CALLER_INPUT_CODES.has(code)) return 'invalid';
  return 'internal';
}

function statusKind(status: number | undefined): FailureKind {
  switch (status) {
    case 404: return 'not_found';
    case 403: return 'forbidden';
    case 409: return 'conflict';
    case 429: return 'rate_limited';
    case 400: return 'invalid';
    default: return 'internal';
  }
}

/**
 * The problem a request's failure answers with: an API problem as is, an
 * authfn client error (such as a rate limit) with its status and code, and
 * anything else as a 500 that logs only the failure's class under `label`.
 */
export function toProblem(
  error: unknown,
  services: Pick<InterfaceApiServices, 'logError'> | undefined,
  label = 'v1 API request failed'
): ApiProblem {
  if (error instanceof ApiProblem) return error;
  if (error instanceof AuthFnError && error.status < 500) {
    return new ApiProblem(error.status, error.code.toLowerCase(), error.message);
  }
  services?.logError?.(label, failureSummary(error));
  return new ApiProblem(500, 'internal', 'The request could not be completed.');
}

/** A failure's class, code and status: unlike its message, they never quote stored content. */
export function failureSummary(error: unknown): FailureSummary {
  if (typeof error !== 'object' || error === null) return { name: typeof error };
  const { name, code, status } = error as { name?: unknown; code?: unknown; status?: unknown };
  return {
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof status === 'number' ? { status } : {})
  };
}
