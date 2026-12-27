import { AsyncLocalStorage } from 'node:async_hooks';
import {
  AuthFnSessionRevokedError,
  AuthFnUnauthenticatedError,
  AuthFnValidationError,
  type AuthFnEvent,
  type AuthFnPlugin,
  type AuthFnPluginRuntimeContext,
  type AuthFnServer,
  type AuthFnSession,
  type AuthFnUserRecord
} from 'authfn';
import { readPluginRuntimeConfig } from 'authfn/core/plugin-runtime';
import { isAuthFnUserDisabled } from 'authfn/core/users';
import type { GrantSignupBenefits } from '../billing/signup-benefits.js';
import { authenticateAccountMutation } from './request-auth.js';
import type { Adapter } from '@superfunctions/db';
import type { SuperfunctionObservability } from '@superfunctions/observability';
import { createAuthFnRouteMeta } from 'authfn/http/router';
import { jsonSuccess } from 'authfn/http/envelopes';

type NucleusLifecycleRoute = ReturnType<NonNullable<AuthFnPlugin['routes']>>[number];

export interface NucleusLifecyclePluginOptions {
  /** Region ids the account service is configured with; bootstrap refuses any other `region`. */
  regionIds?: string[];
}

/** Runtime dependencies of the Nucleus lifecycle plugin. */
export interface NucleusLifecycleRuntimeConfig {
  /** Gives a newly created user the signup trial and discount without rejecting. */
  grantSignupBenefits?: GrantSignupBenefits;
}

/**
 * Table of the mark of an account that still waits for its signup benefits. The user metadata cannot
 * hold it, because AuthFn returns that to the client. No answer contains a row of this table, a claim
 * of the account keeps it, and deleting the account removes it. The mark is stored as a revoked token
 * whose hash no token has, so it grants nothing.
 */
const SIGNUP_MARK_MODEL = 'widget_tokens';

/** AuthFn route that creates an account or gives a signed-in one a password; its session is no sign-in. */
const PASSWORD_SIGN_UP_PATH = '/sign-up/password';

/** Table and key prefix under which AuthFn stores the one-time code of a native social sign-in. */
const HANDOFF_MODEL = 'oauth_states';
const HANDOFF_KEY_PREFIX = 'social-handoff:';
/** Value of the otherwise empty `nonce` of a one-time code that belongs to the signup of its account. */
const SIGNUP_HANDOFF = 'signup';

/** The AuthFn request that the current async context serves. */
const currentRequest = new AsyncLocalStorage<Request>();
/** Requests that sign up or change a signed-in account; the session they issue does not retry. */
const signupRequests = new WeakSet<Request>();

/** Applies the Nucleus account rules to new users and sessions, and serves the account bootstrap. */
export function nucleusLifecyclePlugin(
  options: NucleusLifecyclePluginOptions = {}
): AuthFnPlugin<'nucleusLifecycle', NucleusLifecycleRuntimeConfig> {
  return {
    name: 'nucleusLifecycle',
    routes: (ctx) => createNucleusLifecycleRoutes(ctx, options),
    hooks: {
      beforeUserCreate: async (ctx, input) => {
        const allowedDomains = readCsv(process.env.NUCLEUS_ALLOWED_EMAIL_DOMAINS);
        const email = typeof input.primaryEmail === 'string' ? input.primaryEmail : undefined;
        if (allowedDomains.length > 0 && email) {
          const domain = email.split('@')[1]?.toLowerCase();
          if (!domain || !allowedDomains.includes(domain)) {
            throw new AuthFnValidationError('Email domain is not allowed for this Nucleus account service', {
              domain
            });
          }
        }
        const metadata = isRecord(input.metadata) ? input.metadata : {};
        const regionId = ctx.environment?.regionId;
        return {
          ...input,
          metadata: {
            ...metadata,
            nucleus: {
              ...readNucleusMetadata(metadata),
              isBootstrapped: true,
              ...(regionId ? { regionId } : {}),
              product: 'nucleus'
            }
          }
        };
      },
      afterUserCreate: async (ctx, user) => {
        if (ctx.request) signupRequests.add(ctx.request);
        await ctx.config?.observability?.events.emit({
          domain: 'authfn',
          type: 'authfn.user.created',
          requestId: requestId(ctx.request),
          userId: typeof user.id === 'string' ? user.id : undefined,
          regionId: ctx.environment?.regionId,
          outcome: 'nucleus-profile-bootstrap',
          metadata: {
            product: 'nucleus'
          }
        });
        if (ctx.config && typeof user.id === 'string') {
          await grantPendingSignupBenefits(ctx.config, user.id);
        }
      },
      beforeSessionIssue: async (ctx, input) => {
        const userId = typeof input.userId === 'string' ? input.userId : undefined;
        const user = userId
          ? await ctx.config?.database.findOne<AuthFnUserRecord>({
              model: 'users',
              where: [{ field: 'id', operator: 'eq', value: userId }],
              namespace: ctx.config.namespace ?? 'authfn'
            })
          : null;
        if (user && isAuthFnUserDisabled(user)) {
          throw new AuthFnSessionRevokedError('Account is disabled');
        }
        if (ctx.config && user && !continuesEarlierStep(ctx.request, input.metadata)) {
          await retrySignupBenefits(ctx.config, user.id);
        }
        const userNucleus = readNucleusMetadata(user?.metadata);

        return {
          ...input,
          metadata: {
            ...(isRecord(input.metadata) ? input.metadata : {}),
            nucleus: {
              ...userNucleus,
              regionId: ctx.environment?.regionId,
              product: 'nucleus'
            }
          },
          regionId: typeof input.regionId === 'string' ? input.regionId : ctx.environment?.regionId
        };
      }
    }
  };
}

function createNucleusLifecycleRoutes(
  ctx: AuthFnPluginRuntimeContext,
  options: NucleusLifecyclePluginOptions
): NucleusLifecycleRoute[] {
  return [
    {
      method: 'POST',
      path: '/nucleus/bootstrap',
      meta: createAuthFnRouteMeta('bootstrapNucleusAccount', 'Complete Nucleus account setup', {
        mode: 'hybrid',
        csrf: true
      }),
      handler: async (request) => {
        const session = await authenticateAccountMutation(ctx, request);
        if (!session || session.type !== 'session') {
          throw new AuthFnUnauthenticatedError('AuthFn session is required');
        }

        const body = await readJsonBody(request);
        const requestedRegionInput = typeof body.region === 'string'
          ? body.region.trim().toLowerCase()
          : '';
        const requestedRegion = requestedRegionInput.length > 0 ? requestedRegionInput : undefined;
        if (requestedRegion !== undefined && !isConfiguredRegion(requestedRegion, options, session.regionId)) {
          throw new AuthFnValidationError('Unknown region', { field: 'region' });
        }
        const regionId = requestedRegion ?? session.regionId;
        const now = new Date();
        const user = await ctx.config.database.findOne<AuthFnUserRecord>({
          model: 'users',
          where: [{ field: 'id', operator: 'eq', value: session.actorId }],
          namespace: ctx.namespace
        });
        if (!user) {
          throw new AuthFnUnauthenticatedError('AuthFn user is required');
        }

        const updatedNucleus = {
          ...readNucleusMetadata(user.metadata),
          isBootstrapped: true,
          regionId: regionId ?? session.regionId,
          product: 'nucleus'
        };
        const updatedUser = await ctx.config.database.update<AuthFnUserRecord>({
          model: 'users',
          where: [{ field: 'id', operator: 'eq', value: user.id }],
          data: {
            metadata: {
              ...(isRecord(user.metadata) ? user.metadata : {}),
              nucleus: updatedNucleus
            },
            updatedAt: now
          },
          namespace: ctx.namespace
        });

        const sessionMetadata = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          nucleus: {
            ...readNucleusMetadata(session.metadata),
            ...updatedNucleus
          }
        };
        await ctx.config.database.update({
          model: 'sessions',
          where: [{ field: 'id', operator: 'eq', value: session.id }],
          data: {
            metadata: sessionMetadata,
            updatedAt: now
          },
          namespace: ctx.namespace
        });

        return jsonSuccess(request, {
          user: updatedUser,
          session: {
            ...session,
            metadata: sessionMetadata,
            regionId: regionId ?? session.regionId
          } satisfies AuthFnSession
        });
      }
    }
  ];
}

function readLifecycleRuntime(config: AuthFnPluginRuntimeContext['config']): NucleusLifecycleRuntimeConfig {
  return readPluginRuntimeConfig<NucleusLifecycleRuntimeConfig>(config, 'nucleusLifecycle');
}

/** Gives an account its missing signup benefits and takes its mark away once it has both; it never rejects. */
async function grantPendingSignupBenefits(
  config: AuthFnPluginRuntimeContext['config'],
  userId: string,
  isWaiting?: () => Promise<boolean>
): Promise<void> {
  await readLifecycleRuntime(config).grantSignupBenefits?.(userId, async () => {
    await config.database.deleteMany(signupMark(config, userId));
  }, isWaiting);
}

/**
 * Does the same at a sign-in, but only for an account that has the mark. A failed read of the mark is
 * logged like a failed benefit and does not stop the sign-in; the next one reads again.
 */
async function retrySignupBenefits(
  config: AuthFnPluginRuntimeContext['config'],
  userId: string
): Promise<void> {
  await grantPendingSignupBenefits(config, userId, async () =>
    (await config.database.findOne(signupMark(config, userId))) !== null);
}

function signupMark({ namespace }: Pick<AuthFnPluginRuntimeContext['config'], 'namespace'>, userId: string) {
  return {
    model: SIGNUP_MARK_MODEL,
    where: [{ field: 'id', operator: 'eq' as const, value: signupMarkId(userId) }],
    namespace: namespace ?? 'authfn'
  };
}

function signupMarkId(userId: string): string {
  return `signup-benefits:${userId}`;
}

/**
 * Whether a session is no new sign-in: it belongs to the signup itself, also when a native app fetches
 * it with the one-time code of that signup, or it follows from a session the user already has.
 */
function continuesEarlierStep(request: Request | undefined, sessionMetadata: unknown): boolean {
  if (isRecord(sessionMetadata) && typeof sessionMetadata.sourceSessionId === 'string') return true;
  return request !== undefined && signupRequests.has(request);
}

/** What `withSignupMarks` needs to know about the account service. */
export interface SignupMarksInput {
  /** Region of this service, recorded in the mark. */
  regionId: string;
  /** Whether billing is switched on; without it, no account is marked. */
  isBillingEnabled?: () => Promise<boolean>;
  /** Gets an event when the mark of a removed user could not be removed. */
  observability?: SuperfunctionObservability<AuthFnEvent>;
}

/**
 * The account database for AuthFn. It stores a new user together with the mark that the user waits for
 * the signup benefits, and removes that mark after the user when AuthFn undoes a failed signup, which
 * runs no account deletion hook. A mark that cannot be removed is reported and does not count as a
 * failed removal of the user. It also notes on the one-time code of a native social sign-in, in the insert that
 * stores the code, that the code belongs to a signup, and recognizes that code when it is exchanged.
 */
export function withSignupMarks(
  database: Adapter,
  { regionId, isBillingEnabled, observability }: SignupMarksInput
): Adapter {
  const overrides: Pick<Adapter, 'create' | 'delete' | 'upsert' | 'findOne'> = {
    create: async <T>(params: Parameters<Adapter['create']>[0]): Promise<T> => {
      if (params.model !== 'users' || !(await isBillingEnabled?.())) return database.create<T>(params);
      const userId = String((params.data as { id: unknown }).id);
      const now = new Date();
      return database.transaction(async (trx) => {
        const user = await trx.create<T>(params);
        await trx.create({
          model: SIGNUP_MARK_MODEL,
          namespace: params.namespace,
          data: {
            id: signupMarkId(userId),
            userId,
            tokenHash: signupMarkId(userId),
            scopes: [],
            regionId,
            expiresAt: now,
            revokedAt: now,
            createdAt: now,
            updatedAt: now
          }
        });
        return user;
      });
    },
    delete: async (params) => {
      await database.delete(params);
      const userId = params.model === 'users' ? readOnlyId(params.where) : undefined;
      if (userId === undefined) return;
      try {
        await database.deleteMany(signupMark(params, userId));
      } catch (error) {
        await observability?.events.emit({
          domain: 'authfn',
          type: 'authfn.plugin.failed',
          requestId: requestId(currentRequest.getStore()),
          actorId: userId,
          userId,
          regionId,
          pluginName: 'nucleusLifecycle',
          outcome: 'observed',
          metadata: {
            operation: `${SIGNUP_MARK_MODEL}.delete`,
            reason: error instanceof Error ? error.name : 'UnknownError'
          }
        });
      }
    },
    upsert: <T>(params: Parameters<Adapter['upsert']>[0]): Promise<T> => {
      const request = currentRequest.getStore();
      if (!isHandoff(params.model, params.create) || !request || !signupRequests.has(request)) {
        return database.upsert<T>(params);
      }
      const nonce = SIGNUP_HANDOFF;
      return database.upsert<T>({
        ...params, create: { ...params.create, nonce }, update: { ...params.update, nonce }
      });
    },
    findOne: async <T>(params: Parameters<Adapter['findOne']>[0]): Promise<T | null> => {
      const row = await database.findOne<T>(params);
      const request = currentRequest.getStore();
      if (request && isHandoff(params.model, row) && row.nonce === SIGNUP_HANDOFF) signupRequests.add(request);
      return row;
    }
  };
  return new Proxy(database, {
    get(target, property) {
      const value: unknown = Reflect.get(Object.hasOwn(overrides, property) ? overrides : target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

/** The ID in a condition that selects exactly one row by its ID. */
function readOnlyId(where: Parameters<Adapter['delete']>[0]['where']): string | undefined {
  const [clause] = where;
  return where.length === 1 && clause?.field === 'id' && clause.operator === 'eq' && typeof clause.value === 'string'
    ? clause.value
    : undefined;
}

function isHandoff(model: string, row: unknown): row is { state_id: string; nonce?: unknown } {
  return model === HANDOFF_MODEL && isRecord(row)
    && typeof row.state_id === 'string' && row.state_id.startsWith(HANDOFF_KEY_PREFIX);
}

/** Lets the account database see which AuthFn request it serves, and tells a password signup from a sign-in. */
export function trackSignupRequests(router: AuthFnServer['router']): void {
  router.use((request, _context, next) => {
    const path = router.match(request.method, new URL(request.url).pathname)?.route.path;
    if (path === PASSWORD_SIGN_UP_PATH) signupRequests.add(request);
    return currentRequest.run(request, next);
  });
}

function readCsv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNucleusMetadata(metadata: unknown): Record<string, unknown> {
  if (!isRecord(metadata)) {
    return {};
  }
  const nucleus = metadata.nucleus;
  return isRecord(nucleus) ? nucleus : {};
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

function requestId(request: Request | undefined): string {
  return request?.headers.get('x-request-id') ?? `req_${Date.now().toString(36)}`;
}

/** Accepts a bootstrap region only when it is one of the plugin's region ids (or the session's region when none are given). */
function isConfiguredRegion(
  region: string,
  options: NucleusLifecyclePluginOptions,
  sessionRegionId: string | undefined
): boolean {
  const allowed = options.regionIds ?? (sessionRegionId ? [sessionRegionId] : []);
  return allowed.some((regionId) => regionId.toLowerCase() === region);
}
