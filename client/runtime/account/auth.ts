import {
  createAuthFnRegionalClient,
  type AuthFnCachedRegion,
  type AuthFnClientOptions,
  type AuthFnClientRequestMetric,
  type AuthFnRegionalClient,
  type AuthFnRegionStorage,
  type AuthFnSocialHandoffClient,
  type AuthFnTransportAuthOptions
} from "@authfn/client";
import type { HttpTransportAuthProvider } from "@superfunctions/http";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import {
  resolveAccountRegion,
  resolveStoredUserInformation
} from "@nucleum/client/runtime/account/account-storage";
import account from "@nucleum/client/runtime/account/account.store";
import {
  resolveAccountBaseUrl,
  resolveAccountCookiePrefix
} from "@nucleum/client/runtime/account/network";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { isExtensionEnvironment } from "@21n/shared-utils/browser-environment";
import { determineIfOffline } from "@nucleum/client/runtime/connectivity";
import type {
  AuthSessionResolution,
  StoredAuthSessionState
} from "@nucleum/client/runtime/account/auth.type";

type StoredRegionValue = string | AuthFnCachedRegion;

/** The regional AuthFn client, including the social handoff exchange it always provides. */
type NucleumAuthClient = AuthFnRegionalClient & AuthFnSocialHandoffClient;

const authClientsMap: Map<string, NucleumAuthClient> = new Map();
const REGION_CACHE_TTL_MS = 15 * 60 * 1000;
/** The client that keeps the last session answer, and the stored account it was asked for. */
let keptSession: { account: string; client: NucleumAuthClient } | undefined;

/** Drops the kept session answer, so the next path change asks the server. */
export function invalidateAuthSession(): void {
  keptSession = undefined;
}

/**
 * Returns the regional AuthFn client for `region`, which defaults to the
 * account's (see `resolveAccountRegion`). Each region has one shared
 * instance, pointed back at it on every call; `isIsolated` returns a new client
 * that no other caller shares, without replacing the shared one.
 * With `signal`, the new client returned stores no region it resolves once the
 * signal aborts; a shared instance it replaces is not bound to the signal.
 */
export const authClient = async (params?: {
  region?: string;
  isPreventCachedInstance?: boolean;
  isIsolated?: boolean;
  signal?: AbortSignal;
}): Promise<NucleumAuthClient> => {
  const region = params?.region ?? (await resolveAccountRegion());
  const cacheKey = region;
  if (
    authClientsMap.has(cacheKey) &&
    !params?.isPreventCachedInstance &&
    !params?.isIsolated
  ) {
    const existing = authClientsMap.get(cacheKey) as NucleumAuthClient;
    existing.setCurrentRegionId(region);
    return existing;
  }

  const client = createRegionalAuthClient(region, params?.signal);
  if (!params?.isIsolated) {
    authClientsMap.set(
      cacheKey,
      params?.signal ? createRegionalAuthClient(region) : client
    );
  }
  return client;
};

function createRegionalAuthClient(
  region: string,
  signal?: AbortSignal,
  sessionReuse?: AuthFnClientOptions["sessionReuse"]
): NucleumAuthClient {
  const client = createAuthFnRegionalClient({
    defaultRegionId: region,
    resolveBaseUrl: resolveAuthFnBaseUrl,
    storage: createNucleusRegionStorage(signal),
    cacheTtlMs: REGION_CACHE_TTL_MS,
    clientOptions: {
      cookiePrefix: resolveAccountCookiePrefix(region),
      credentials: "include",
      sessionReuse,
      bearerToken: shouldUseAuthFnBearerSession()
        ? async () =>
            (await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)) ??
            undefined
        : undefined,
      onRequestMetric: emitAccountNetworkMetric
    },
    onRegionChanged: async (event) => {
      if (signal?.aborted) return;
      await Promise.all([
        clientStorage.set(ClientStorageKey.REGION, event.toRegionId),
        moveConfirmedRegion(event, signal)
      ]);
    }
  });
  client.setCurrentRegionId(region);
  return client;
}

/**
 * Moves the signed-in account to the region the service reports for its email,
 * also in the account kept for the next load unless another tab has since signed
 * out or switched. Lookups of other emails, such as in a sign-in form, leave it
 * as it is, and so does a sign-out or an ended `signal` while the stored account
 * is read. The loaded account moves only once the stored one has. A sign-out in
 * another tab between that read and the write is not noticed.
 */
async function moveConfirmedRegion(
  event: { identifier: string; toRegionId: string },
  signal?: AbortSignal
) {
  const current = account.get()?.userInfo;
  if (
    !current?.email ||
    current.region === event.toRegionId ||
    normalizeIdentifier(current.email) !== event.identifier
  ) {
    return;
  }
  const isStillLoaded = () => account.get()?.userInfo?.id === current.id;
  try {
    const stored = resolveStoredUserInformation(
      await clientStorage.get(ClientStorageKey.USER_INFO)
    );
    if (signal?.aborted || !isStillLoaded()) return;
    if (stored?.id === current.id) {
      await clientStorage.set(ClientStorageKey.USER_INFO, {
        ...stored,
        region: event.toRegionId
      });
    }
    if (!isStillLoaded()) return;
    account.update((value) => ({
      ...value,
      userInfo: { ...(value.userInfo ?? current), region: event.toRegionId }
    }));
  } catch (error) {
    logger.error({ at: "authClient.moveConfirmedRegion", error });
  }
}

export function resolveAuthFnBaseUrl(region: string) {
  return `${resolveAccountBaseUrl(region).replace(/\/$/, "")}/auth`;
}

export function shouldUseAuthFnBearerSession(): boolean {
  if (typeof window === "undefined") return false;
  return (
    import.meta.env?.VITE_NATIVE_EMBED === "true" || isExtensionEnvironment()
  );
}

export function resolveAuthFnSessionMode(): "cookie" | "hybrid" {
  return shouldUseAuthFnBearerSession() ? "hybrid" : "cookie";
}

export async function createNucleumAuthFnTransportAuth(
  input: AuthFnTransportAuthOptions = {}
): Promise<HttpTransportAuthProvider> {
  return (await authClient()).createTransportAuth({
    ...input,
    onUnauthorized(event) {
      if (event.status === 401) invalidateAuthSession();
      return input.onUnauthorized?.(event);
    }
  });
}

/** Applies the regional account session to requests outside AuthFn's own routes. */
export async function createAccountSessionRequestPolicy(region: string) {
  const isBearerSession = shouldUseAuthFnBearerSession();
  const credentials: RequestCredentials = isBearerSession ? "omit" : "include";
  const transport = await createNucleumAuthFnTransportAuth({
    cookiePrefix: resolveAccountCookiePrefix(region)
  });
  return {
    credentials,
    async getRequestHeaders(init?: RequestInit) {
      const headers = new Headers(init?.headers);
      new Headers((await transport.getRequestHeaders?.()) ?? undefined).forEach(
        (value, name) => headers.set(name, value)
      );
      if (isBearerSession || init?.method === "GET") {
        headers.delete("x-authfn-csrf");
      }
      return headers;
    }
  };
}

/**
 * Reads the AuthFn CSRF cookie that accompanies a cookie session for the
 * account region, so cookie-authenticated mutations can echo it in a header.
 */
function readAuthFnCsrfToken(region: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const name = `${resolveAccountCookiePrefix(region)}.csrf`;
  for (const entry of document.cookie.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    if (entry.slice(0, separator).trim() !== name) continue;
    const rawValue = entry.slice(separator + 1).trim();
    try {
      return decodeURIComponent(rawValue) || undefined;
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Completes Nucleus account setup through the account service. Bearer
 * sessions (native embed, extension) send only the stored token, without
 * cookies, so a coexisting cookie session cannot take precedence; web cookie
 * sessions send the session cookie with its CSRF token. Returns `not-authfn`
 * when no AuthFn session credential is available, including a leftover CSRF
 * cookie whose session is gone (401).
 */
export async function bootstrapNucleusAccount(region: string) {
  const isBearerSession = shouldUseAuthFnBearerSession();
  const token = isBearerSession
    ? await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)
    : undefined;
  const csrfToken = isBearerSession ? undefined : readAuthFnCsrfToken(region);
  if (isBearerSession ? !token : !csrfToken) {
    return { kind: "not-authfn" as const };
  }

  try {
    const response = await fetch(
      `${resolveAuthFnBaseUrl(region)}/nucleus/bootstrap`,
      {
        method: "POST",
        credentials: token ? "omit" : "include",
        headers: {
          "content-type": "application/json",
          ...(token
            ? { authorization: `Bearer ${token}` }
            : { "x-authfn-csrf": csrfToken as string })
        },
        body: JSON.stringify({ region })
      }
    );
    invalidateAuthSession();
    const result = await response.json().catch(() => null);
    if (!token && response.status === 401) {
      return { kind: "not-authfn" as const };
    }
    if (!response.ok || !result?.ok || !result.data?.session) {
      return {
        kind: "failed" as const,
        status: response.status,
        error: result?.error
      };
    }

    return {
      kind: "success" as const,
      token: token ?? undefined,
      session: result.data.session
    };
  } catch (error) {
    return {
      kind: "failed" as const,
      status: 0,
      error
    };
  }
}

/** Any change a client makes, such as a sign-in or sign-out, and any 401 drop the kept answer. */
function emitAccountNetworkMetric(metric: AuthFnClientRequestMetric) {
  const isChange = metric.method !== "GET" && metric.path !== "/regions/lookup";
  if (isChange || metric.status === 401) invalidateAuthSession();
  if (!shouldEmitAccountLatencyMetric()) return;
  logger.debug({
    at: "authfn.account.network",
    method: metric.method,
    path: metric.path,
    status: metric.status,
    ok: metric.ok,
    durationMs: round(metric.durationMs),
    requestId: metric.requestId,
    serverTiming: metric.serverTiming,
    dbDurationMs: metric.dbDurationMs,
    dbCallCount: metric.dbCallCount,
    dbMaxDurationMs: metric.serverTiming?.match(/dbmax;dur=([0-9.]+)/)?.[1],
    cacheDurationMs: metric.cacheDurationMs,
    cacheCallCount: metric.cacheCallCount,
    lookupDurationMs: metric.lookupDurationMs,
    lookupCallCount: metric.lookupCallCount,
    workerColo: metric.workerColo,
    accountRegion: metric.accountRegion,
    error: metric.error
  });
}

function shouldEmitAccountLatencyMetric(): boolean {
  if (import.meta.env?.VITE_ACCOUNT_LATENCY_DEBUG === "true") return true;
  if (typeof window === "undefined") return false;
  return window.localStorage?.getItem("accountLatencyDebug") === "true";
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export async function resolveStoredAuthSessionState(): Promise<StoredAuthSessionState> {
  const shouldUseBearerSession = shouldUseAuthFnBearerSession();
  const authFnToken = shouldUseBearerSession
    ? ((await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)) ?? undefined)
    : undefined;
  if (!shouldUseBearerSession) {
    await clientStorage.remove(ClientStorageKey.AUTHFN_TOKEN);
  }
  const [
    offlineSessionId,
    storedUserInfo,
    storedUser,
    datafnOfflinability,
    isOffline
  ] = await Promise.all([
    clientStorage.get(ClientStorageKey.OFFLINE_SESSION_ID),
    clientStorage.get(ClientStorageKey.USER_INFO),
    clientStorage.get(ClientStorageKey.USER),
    clientStorage.get(ClientStorageKey.DATAFN_OFFLINABILITY),
    typeof window === "undefined" ? false : determineIfOffline()
  ]);
  const hasStoredUserInfo = Boolean(storedUserInfo);
  const hasStoredCloudIdentity = Boolean(
    authFnToken || storedUserInfo || storedUser
  );
  return {
    shouldUseBearerSession,
    authFnToken,
    offlineSessionId: offlineSessionId ?? undefined,
    hasStoredUserInfo,
    hasStoredCloudIdentity,
    hasOfflineOnlySession: Boolean(offlineSessionId && !hasStoredCloudIdentity),
    isDatafnOfflinabilityEnabled: datafnOfflinability !== "false",
    isOffline
  };
}

export function canUseStoredCloudSession(
  state: StoredAuthSessionState,
  error?: unknown,
  isException = false
) {
  return Boolean(
    state.hasStoredUserInfo &&
    state.isDatafnOfflinabilityEnabled &&
    (state.isOffline || isException || isRetryableAuthFnError(error))
  );
}

export function isRetryableAuthFnError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; retryable?: unknown };
  return (
    candidate.retryable === true || candidate.code === "AUTHFN_NETWORK_ERROR"
  );
}

export async function clearStoredCloudAuthState(): Promise<void> {
  authClientsMap.clear();
  invalidateAuthSession();
  await Promise.all([
    clientStorage.remove(ClientStorageKey.AUTHFN_TOKEN),
    clientStorage.remove(ClientStorageKey.AUTHFN_WIDGET_TOKEN),
    clientStorage.remove(ClientStorageKey.STOKEN),
    clientStorage.remove(ClientStorageKey.USER),
    clientStorage.remove(ClientStorageKey.USER_INFO),
    clientStorage.remove(ClientStorageKey.USER_PLAN),
    clientStorage.remove(ClientStorageKey.USER_REGION_MAP),
    clientStorage.remove(ClientStorageKey.OFFLINE_SESSION_ID)
  ]);
}

function resolveFailedAuthSession(
  storedState: StoredAuthSessionState,
  error: unknown
): AuthSessionResolution {
  const canUseCachedCloudSession = canUseStoredCloudSession(storedState, error);
  logger.warn({
    at: "resolveAuthSession.session.failed",
    hasAuthFnToken: Boolean(storedState.authFnToken),
    hasOfflineSession: Boolean(storedState.offlineSessionId),
    hasOfflineOnlySession: storedState.hasOfflineOnlySession,
    canUseStoredCloudSession: canUseCachedCloudSession,
    error,
    currentPath: window.location.pathname
  });
  return canUseCachedCloudSession
    ? { status: "cached-cloud", storedState, error }
    : { status: "unavailable", storedState, error };
}

async function resolveMissingAuthSession(
  storedState: StoredAuthSessionState
): Promise<AuthSessionResolution> {
  if (storedState.hasStoredCloudIdentity) {
    await clearStoredCloudAuthState();
  }
  logger.warn({
    at: "resolveAuthSession.session.missing",
    hasStoredCloudIdentity: storedState.hasStoredCloudIdentity,
    hasAuthFnToken: Boolean(storedState.authFnToken),
    hasOfflineSession: Boolean(storedState.offlineSessionId),
    currentPath: window.location.pathname
  });
  return {
    status: storedState.hasStoredCloudIdentity ? "expired" : "signed-out",
    storedState
  };
}

/** The account that was stored when a check asked the server: empty once an older check cleared it. */
type RunningSessionCheck = { account: string | undefined };

/** The checks that are waiting for an answer, in the order in which they asked. */
const runningChecks = new Set<RunningSessionCheck>();

/**
 * Lets the checks that asked after `check` still store their own answer once
 * `check` clears `account`. Those that asked before it end with the account.
 */
function keepLaterChecks(check: RunningSessionCheck, account: string | undefined) {
  const checks = [...runningChecks];
  for (const later of checks.slice(checks.indexOf(check) + 1)) {
    if (account && later.account === account) later.account = "";
  }
}

/** Names the account and region stored for all tabs, to tell whether they have changed. */
async function describeStoredAccount(region: string) {
  const stored = resolveStoredUserInformation(await clientStorage.get(ClientStorageKey.USER_INFO));
  return JSON.stringify([stored?.id, region]);
}

/**
 * Asks for the session of a path change, and for up to 60 seconds gives the same
 * answer while the stored account and its region stay the same. Returns nothing
 * when they changed or the answer was dropped while the service was asked.
 */
async function getKeptSession(signal?: AbortSignal) {
  const region = await resolveAccountRegion();
  const accountAsked = await describeStoredAccount(region);
  if (keptSession?.account !== accountAsked) {
    keptSession = {
      account: accountAsked,
      client: createRegionalAuthClient(region, undefined, { maxAgeMs: 60_000 })
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", invalidateOnVisibility);
    }
  }
  const asked = keptSession;
  const answer = await asked.client.getSession({ signal });
  const accountNow = await describeStoredAccount(await resolveAccountRegion());
  const isCurrent = keptSession === asked && accountNow === accountAsked;
  return isCurrent || !answer.ok ? answer : undefined;
}

function invalidateOnVisibility(): void {
  if (document.visibilityState === "visible") invalidateAuthSession();
}

/**
 * Resolves the stored session, from the kept answer unless `fresh` is set or the
 * session is a bearer session. Once `signal` aborts (a sign-out or a newer
 * resolution), what AuthFn returns later, including a region it resolves, is
 * neither stored nor cleared, and every result returned after the abort is
 * signed out, including a stored-session (cached-cloud or offline-only)
 * result whose storage read spanned the abort.
 */
export async function resolveAuthSession(options?: {
  signal?: AbortSignal;
  fresh?: boolean;
}): Promise<AuthSessionResolution> {
  const resolution = await resolveUnfencedAuthSession(options);
  if (options?.signal?.aborted) {
    return { status: "signed-out", storedState: resolution.storedState };
  }
  return resolution;
}

/** The account stored for all tabs, also when only its session is stored yet. */
async function readStoredIdentity(): Promise<string | undefined> {
  const info = await clientStorage.get(ClientStorageKey.USER_INFO);
  const hasSession = Boolean(await clientStorage.get(ClientStorageKey.USER));
  return resolveStoredUserInformation(info)?.id ?? (info || hasSession ? "unnamed" : undefined);
}

/**
 * Checks once from the stored state. A check whose stored account has ended or
 * changed by the time its session would be stored starts over, and so does one
 * whose kept answer was dropped meanwhile. One that had an account
 * (`hadAccount`) is then signed out when nothing is stored any more.
 */
async function resolveUnfencedAuthSession(
  options?: { signal?: AbortSignal; fresh?: boolean },
  hadAccount = false
): Promise<AuthSessionResolution> {
  const storedState = await resolveStoredAuthSessionState();
  if (typeof window === "undefined" || (hadAccount && !storedState.hasStoredCloudIdentity)) {
    return {
      status: "signed-out",
      storedState
    };
  }
  if (storedState.hasOfflineOnlySession) {
    return {
      status: "offline-only",
      storedState
    };
  }
  if (canUseStoredCloudSession(storedState)) {
    return {
      status: "cached-cloud",
      storedState
    };
  }

  const check: RunningSessionCheck = { account: await readStoredIdentity() };
  runningChecks.add(check);
  try {
    const isKept = !options?.fresh && !storedState.shouldUseBearerSession;
    const keptAnswer = isKept ? await getKeptSession(options?.signal) : undefined;
    if (isKept && !keptAnswer) {
      return resolveUnfencedAuthSession({ ...options, fresh: true }, Boolean(check.account));
    }
    const client = await authClient({
      isPreventCachedInstance: true,
      signal: options?.signal
    });
    const session = keptAnswer ?? (await client.getSession());
    if (options?.signal?.aborted) {
      return { status: "signed-out", storedState };
    }
    if (!session.ok) {
      return resolveFailedAuthSession(storedState, session.error);
    }
    if (!session.data.session) {
      const endedAccount = await readStoredIdentity();
      if (options?.signal?.aborted) {
        return { status: "signed-out", storedState };
      }
      if (storedState.hasStoredCloudIdentity) keepLaterChecks(check, endedAccount);
      return resolveMissingAuthSession(storedState);
    }
    let activeSession = session.data.session;
    if (activeSession.primaryEmail) {
      const identifier = activeSession.primaryEmail;
      let home = await client.resolveRegion({ identifier });
      if (home && home.regionId !== activeSession.regionId) {
        home = await client.resolveRegion({ identifier, forceRefresh: true });
      }
      if (home) activeSession = { ...activeSession, regionId: home.regionId };
    }
    const storedAccount = (await readStoredIdentity()) ?? "";
    if (options?.signal?.aborted) {
      return { status: "signed-out", storedState };
    }
    if (check.account !== undefined && check.account !== storedAccount) {
      return resolveUnfencedAuthSession(options, Boolean(check.account));
    }
    await clientStorage.set(ClientStorageKey.USER, activeSession);
    logger.info({
      at: "resolveAuthSession.session.result",
      hasAuthFnToken: Boolean(storedState.authFnToken),
      hasOfflineSession: Boolean(storedState.offlineSessionId),
      hasOfflineOnlySession: storedState.hasOfflineOnlySession,
      canUseStoredCloudSession: canUseStoredCloudSession(storedState),
      hasSession: true,
      regionId: activeSession.regionId,
      currentPath: window.location.pathname
    });
    return {
      status: "authenticated",
      storedState,
      session: activeSession
    };
  } catch (error) {
    if (options?.signal?.aborted) {
      return { status: "signed-out", storedState };
    }
    const canUseCachedCloudSession = canUseStoredCloudSession(
      storedState,
      error,
      true
    );
    logger.error({
      at: "resolveAuthSession.exception",
      error,
      canUseStoredCloudSession: canUseCachedCloudSession
    });
    if (canUseCachedCloudSession) {
      return {
        status: "cached-cloud",
        storedState,
        error
      };
    }
    return {
      status: "unavailable",
      storedState,
      error
    };
  } finally {
    runningChecks.delete(check);
  }
}

export async function performSessionCheck(): Promise<boolean | undefined> {
  const resolution = await resolveAuthSession({ fresh: true });
  if (
    resolution.status === "authenticated" ||
    resolution.status === "offline-only" ||
    resolution.status === "cached-cloud"
  ) {
    return true;
  }
  if (resolution.status === "unavailable") {
    return undefined;
  }
  return false;
}

function createNucleusRegionStorage(signal?: AbortSignal): AuthFnRegionStorage {
  return {
    async get(identifier) {
      const map = await readRegionMap();
      const value = map[normalizeIdentifier(identifier)];
      if (!value) return null;
      return typeof value === "string"
        ? regionValueFromLegacyString(identifier, value)
        : value;
    },
    async set(identifier, value) {
      const map = await readRegionMap();
      if (signal?.aborted) return;
      map[normalizeIdentifier(identifier)] = value;
      await clientStorage.set(ClientStorageKey.USER_REGION_MAP, map);
    },
    async delete(identifier) {
      const map = await readRegionMap();
      if (signal?.aborted) return;
      delete map[normalizeIdentifier(identifier)];
      await clientStorage.set(ClientStorageKey.USER_REGION_MAP, map);
    }
  };
}

async function readRegionMap(): Promise<Record<string, StoredRegionValue>> {
  const raw =
    (await clientStorage.get(ClientStorageKey.USER_REGION_MAP)) ?? "{}";
  if (typeof raw === "object" && raw !== null) {
    return raw as Record<string, StoredRegionValue>;
  }
  try {
    return JSON.parse(raw) as Record<string, StoredRegionValue>;
  } catch {
    return {};
  }
}

function regionValueFromLegacyString(
  identifier: string,
  regionId: string
): AuthFnCachedRegion {
  const normalized = normalizeIdentifier(identifier);
  return {
    identifier: normalized,
    regionId,
    authority: resolveAccountBaseUrl(regionId),
    cachedAt: Date.now(),
    expiresAt: Date.now() + REGION_CACHE_TTL_MS
  };
}

function normalizeIdentifier(identifier: string) {
  return identifier.trim().toLowerCase();
}
