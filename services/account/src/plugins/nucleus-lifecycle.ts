import { createHash } from 'node:crypto';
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
 * Key in the user metadata of an account that still waits for its signup benefits. It stands beside
 * `nucleus`, because every build copies `nucleus` into the sessions, and it stays out of client answers.
 */
const SIGNUP_BENEFITS_PENDING = 'signupBenefitsPending';

/**
 * Value of the signup mark. It counts only when it holds the account's own user ID. AuthFn draws that
 * ID after it has read the caller's profile, so a mark from a caller never counts, even in an account
 * stored by an older build that kept the caller's metadata.
 */
interface SignupMark {
  userId: string;
  /** Digest of the one-time code with which a native app fetches the session of this signup. */
  handoff?: string;
}

type AccountDatabase = Pick<AuthFnPluginRuntimeContext['config'], 'database' | 'namespace'>;

/** AuthFn route that creates an account or gives a signed-in one a password; its session is no sign-in. */
const PASSWORD_SIGN_UP_PATH = '/sign-up/password';
/** AuthFn route that exchanges the one-time code of a native social sign-in for a session. */
const SOCIAL_HANDOFF_EXCHANGE_PATH = '/social/handoff/exchange';
/** AuthFn route that returns the stored user metadata as it is. */
const ACCOUNT_DETAILS_PATH = '/account';

/** Requests that sign up or change a signed-in account; the session they issue does not retry. */
const signupRequests = new WeakSet<Request>();
/** The user that a request created. */
const createdUsers = new WeakMap<Request, string>();
/** Digest of the one-time code that a request exchanges for a session. */
const exchangedHandoffs = new WeakMap<Request, string>();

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
        const isBillingEnabled = ctx.config
          ? await readLifecycleRuntime(ctx.config).isBillingEnabled?.()
          : false;
        return {
          ...input,
          metadata: {
            ...withoutSignupMark(metadata),
            ...(isBillingEnabled ? { [SIGNUP_BENEFITS_PENDING]: true } : {}),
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
        if (ctx.request && typeof user.id === 'string') {
          signupRequests.add(ctx.request);
          createdUsers.set(ctx.request, user.id);
        }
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
        const mark = user ? readSignupMark(user) : null;
        if (ctx.config && user && mark && !continuesEarlierStep(mark, ctx.request, input.metadata)) {
          await grantPendingSignupBenefits(ctx.config, user.id);
        }

        return {
          ...input,
          metadata: {
            ...(isRecord(input.metadata) ? input.metadata : {}),
            nucleus: {
              ...readNucleusMetadata(user?.metadata),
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
        const updatedNucleus = {
          isBootstrapped: true,
          regionId: regionId ?? session.regionId,
          product: 'nucleus'
        };
        const user = await changeUserMetadata(ctx.config, session.actorId, (metadata) => ({
          ...metadata,
          nucleus: { ...readNucleusMetadata(metadata), ...updatedNucleus }
        }));
        if (!user) {
          throw new AuthFnUnauthenticatedError('AuthFn user is required');
        }

        const sessionMetadata = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          nucleus: {
            ...readNucleusMetadata(session.metadata),
            ...readNucleusMetadata(user.metadata)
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
          user: { ...user, metadata: withoutSignupMark(user.metadata ?? {}) },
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
  await readLifecycleRuntime(config).grantSignupBenefits?.(userId, async () => {
    await changeUserMetadata(config, userId, (metadata) =>
      SIGNUP_BENEFITS_PENDING in metadata ? withoutSignupMark(metadata) : null);
  });
}

/**
 * Whether a session is no new sign-in: it belongs to the signup itself, also when a native app fetches
 * it with the one-time code of that signup, or it follows from a session the user already has.
 */
function continuesEarlierStep(mark: SignupMark, request: Request | undefined, sessionMetadata: unknown): boolean {
  if (isRecord(sessionMetadata) && typeof sessionMetadata.sourceSessionId === 'string') return true;
  if (!request) return false;
  return signupRequests.has(request)
    || (mark.handoff !== undefined && mark.handoff === exchangedHandoffs.get(request));
}

/**
 * Changes the metadata of a user without losing a simultaneous change, and returns the user as stored,
 * or null when there is none. Nothing is written when `change` returns null. The first write locks the
 * user row until the transaction ends, so the metadata read after it is current.
 */
async function changeUserMetadata(
  { database, namespace }: AccountDatabase,
  userId: string,
  change: (metadata: Record<string, unknown>) => Record<string, unknown> | null
): Promise<AuthFnUserRecord | null> {
  const row = {
    model: 'users',
    where: [{ field: 'id', operator: 'eq' as const, value: userId }],
    namespace: namespace ?? 'authfn'
  };
  const found = await database.findOne<AuthFnUserRecord>(row);
  if (!found || !change(found.metadata ?? {})) return found;
  return database.transaction(async (trx) => {
    await trx.updateMany({ ...row, data: { updatedAt: new Date() } });
    const user = await trx.findOne<AuthFnUserRecord>(row);
    const metadata = user && change(user.metadata ?? {});
    if (!metadata) return user;
    await trx.updateMany({ ...row, data: { metadata } });
    return { ...user, metadata };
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
        if (!isRecord(metadata) || metadata[SIGNUP_BENEFITS_PENDING] !== true) return target.create<T>(params);
        const bound = { ...metadata, [SIGNUP_BENEFITS_PENDING]: { userId: id } };
        return target.create<T>({ ...params, data: { ...params.data, metadata: bound } });
      };
    }
  });
}

function readSignupMark(user: AuthFnUserRecord): SignupMark | null {
  const mark = user.metadata?.[SIGNUP_BENEFITS_PENDING];
  if (!isRecord(mark) || mark.userId !== user.id) return null;
  return { userId: user.id, ...(typeof mark.handoff === 'string' ? { handoff: mark.handoff } : {}) };
}

function withoutSignupMark(metadata: Record<string, unknown>): Record<string, unknown> {
  const { [SIGNUP_BENEFITS_PENDING]: _mark, ...rest } = metadata;
  return rest;
}

/**
 * Follows the signup mark through AuthFn's routes, for every path the router accepts for them: it tells
 * a signup from a sign-in where the session hook cannot, and keeps the mark out of the account details.
 */
export function trackSignupMarks(router: AuthFnServer['router'], accounts: AccountDatabase): void {
  router.use(async (request, _context, next) => {
    const path = router.match(request.method, new URL(request.url).pathname)?.route.path;
    if (path === PASSWORD_SIGN_UP_PATH) signupRequests.add(request);
    if (path === SOCIAL_HANDOFF_EXCHANGE_PATH) {
      const body: unknown = await request.clone().json().catch(() => null);
      if (isRecord(body) && typeof body.code === 'string') exchangedHandoffs.set(request, digest(body.code));
    }
    const response = await next();
    const createdUserId = createdUsers.get(request);
    const location = response.headers.get('location');
    if (createdUserId && location) await bindSignupHandoff(accounts, createdUserId, location);
    if (!response.ok || request.method !== 'GET' || path !== ACCOUNT_DETAILS_PATH) return response;
    const answer = JSON.parse(await response.text(), (key, value: unknown) =>
      key === SIGNUP_BENEFITS_PENDING ? undefined : value) as unknown;
    return new Response(JSON.stringify(answer), response);
  });
}

/**
 * Stores in the mark of a new account which one-time code belongs to its signup, before a native app
 * gets that code. A failure does not stop the signup; the retry then runs when the code is exchanged.
 */
async function bindSignupHandoff(accounts: AccountDatabase, userId: string, location: string): Promise<void> {
  const fragment = new URLSearchParams(location.split('#')[1]);
  const code = fragment.get('token');
  if (fragment.get('handoff') !== 'code' || !code) return;
  await changeUserMetadata(accounts, userId, (metadata) =>
    SIGNUP_BENEFITS_PENDING in metadata
      ? { ...metadata, [SIGNUP_BENEFITS_PENDING]: { userId, handoff: digest(code) } satisfies SignupMark }
      : null).catch(() => null);
}

function digest(code: string): string {
  return createHash('sha256').update(code).digest('hex');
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
