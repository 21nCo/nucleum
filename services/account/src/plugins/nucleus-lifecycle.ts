import {
  AuthFnSessionRevokedError,
  AuthFnUnauthenticatedError,
  AuthFnValidationError,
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
import { normalizePath } from '@superfunctions/http';
import type { Adapter } from '@superfunctions/db';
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
  /** Whether billing is switched on; without it, no account is marked as waiting for its signup benefits. */
  isBillingEnabled?: () => Promise<boolean>;
}

/**
 * Key in the `nucleus` user metadata of an account that still waits for its signup benefits.
 * It counts only when it holds the account's own user ID. AuthFn draws that ID after it has read
 * the caller's profile, so a mark from a caller never counts, even in an account stored by an
 * older build that kept the caller's metadata. It stays out of sessions and client answers.
 */
const SIGNUP_BENEFITS_PENDING = 'signupBenefitsPending';

/** AuthFn route that issues the session of a native social sign-in, apart from the provider callback. */
const SOCIAL_HANDOFF_EXCHANGE_PATH = '/social/handoff/exchange';
/** AuthFn route that returns the stored user metadata as it is. */
const ACCOUNT_DETAILS_PATH = '/account';

/** Applies the Nucleus account rules to new users and sessions, and serves the account bootstrap. */
export function nucleusLifecyclePlugin(
  options: NucleusLifecyclePluginOptions = {}
): AuthFnPlugin<'nucleusLifecycle', NucleusLifecycleRuntimeConfig> {
  /** Requests that created an account; the session they issue is no sign-in, so it does not retry. */
  const signupRequests = new WeakSet<Request>();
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
        const isBillingEnabled = ctx.config
          ? await readLifecycleRuntime(ctx.config).isBillingEnabled?.()
          : false;
        return {
          ...input,
          metadata: {
            ...metadata,
            nucleus: {
              ...withoutSignupMark(readNucleusMetadata(metadata)),
              ...(isBillingEnabled ? { [SIGNUP_BENEFITS_PENDING]: true } : {}),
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
        const userNucleus = readNucleusMetadata(user?.metadata);
        if (ctx.config && user && userNucleus[SIGNUP_BENEFITS_PENDING] === user.id) {
          const continuesSignup = (ctx.request !== undefined && signupRequests.has(ctx.request))
            || await continuesEarlierRequest(ctx.config, ctx.request, user.id, input.metadata);
          if (!continuesSignup) await grantPendingSignupBenefits(ctx.config, user.id);
        }

        return {
          ...input,
          metadata: {
            ...(isRecord(input.metadata) ? input.metadata : {}),
            nucleus: {
              ...withoutSignupMark(userNucleus),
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
            ...withoutSignupMark(updatedNucleus)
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
          user: {
            ...updatedUser,
            metadata: {
              ...(isRecord(updatedUser.metadata) ? updatedUser.metadata : {}),
              nucleus: withoutSignupMark(updatedNucleus)
            }
          },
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
  userId: string
): Promise<void> {
  await readLifecycleRuntime(config).grantSignupBenefits?.(userId, () => clearSignupMark(config, userId));
}

/**
 * Whether a session belongs to a sign-in or signup that another request began: one handed over from
 * an existing session, or the first session of an account that signed up in a native app. A failed
 * lookup counts as such, so that it never stops the sign-in; the mark then waits for the next one.
 */
async function continuesEarlierRequest(
  config: AuthFnPluginRuntimeContext['config'],
  request: Request | undefined,
  userId: string,
  sessionMetadata: unknown
): Promise<boolean> {
  if (isRecord(sessionMetadata) && typeof sessionMetadata.sourceSessionId === 'string') return true;
  if (!request || !normalizePath(new URL(request.url).pathname).endsWith(SOCIAL_HANDOFF_EXCHANGE_PATH)) return false;
  try {
    const earlierSession = await config.database.findOne({
      model: 'sessions',
      where: [{ field: 'userId', operator: 'eq', value: userId }],
      namespace: config.namespace ?? 'authfn'
    });
    return earlierSession === null;
  } catch {
    return true;
  }
}

/**
 * Takes the signup mark away. The first write locks the user row until the transaction ends, so the
 * metadata read after it is current and no other change can come between that read and the last write.
 */
async function clearSignupMark(config: AuthFnPluginRuntimeContext['config'], userId: string): Promise<void> {
  const row = {
    model: 'users',
    where: [{ field: 'id', operator: 'eq' as const, value: userId }],
    namespace: config.namespace ?? 'authfn'
  };
  await config.database.transaction(async (trx) => {
    await trx.updateMany({ ...row, data: { updatedAt: new Date() } });
    const user = await trx.findOne<AuthFnUserRecord>(row);
    const nucleus = readNucleusMetadata(user?.metadata);
    if (!user || !(SIGNUP_BENEFITS_PENDING in nucleus)) return;
    await trx.updateMany({
      ...row,
      data: { metadata: { ...user.metadata, nucleus: withoutSignupMark(nucleus) } }
    });
  });
}

/**
 * The account database for AuthFn, which replaces the `true` that `beforeUserCreate` leaves as the
 * mark with the new user's ID in the same insert that stores the user.
 */
export function bindSignupMarks(database: Adapter): Adapter {
  return new Proxy(database, {
    get(target, property) {
      if (property !== 'create') {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return <T>(params: Parameters<Adapter['create']>[0]): Promise<T> => {
        const { id, metadata } = params.data as { id?: unknown; metadata?: unknown };
        const nucleus = readNucleusMetadata(metadata);
        if (!isRecord(metadata) || nucleus[SIGNUP_BENEFITS_PENDING] !== true) return target.create<T>(params);
        const bound = { ...metadata, nucleus: { ...nucleus, [SIGNUP_BENEFITS_PENDING]: id } };
        return target.create<T>({ ...params, data: { ...params.data, metadata: bound } });
      };
    }
  });
}

function withoutSignupMark(nucleus: Record<string, unknown>): Record<string, unknown> {
  const { [SIGNUP_BENEFITS_PENDING]: _mark, ...rest } = nucleus;
  return rest;
}

/** Keeps the signup mark out of AuthFn's account details, for every path the router accepts for them. */
export function hideSignupMark(router: AuthFnServer['router']): void {
  router.use(async (request, _context, next) => {
    const response = await next();
    const path = router.match(request.method, new URL(request.url).pathname)?.route.path;
    if (!response.ok || request.method !== 'GET' || path !== ACCOUNT_DETAILS_PATH) return response;
    const answer = JSON.parse(await response.text(), (key, value: unknown) =>
      key === SIGNUP_BENEFITS_PENDING ? undefined : value) as unknown;
    return new Response(JSON.stringify(answer), response);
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
