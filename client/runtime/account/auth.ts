import {
  createAuthFnRegionalClient,
  type AuthFnCachedRegion,
  type AuthFnClientRequestMetric,
  type AuthFnRegionalClient,
  type AuthFnRegionStorage,
  type AuthFnSessionReuseClient,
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
type NucleumAuthClient = AuthFnRegionalClient &
  AuthFnSocialHandoffClient &
  AuthFnSessionReuseClient;

let sharedClient: { region: string; client: NucleumAuthClient } | undefined;
/** The stored account at the last call for the shared client. */
let sharedAccountId: string | undefined;
let accountIdentityVersion = 0;
let sessionVersion = 0;
const REGION_CACHE_TTL_MS = 15 * 60 * 1000;
/** How often an overtaken check asks again before it stays undecided. */
const MAX_SESSION_RECHECKS = 2;

/**
 * Shares one client while its region and cookie prefix apply. The region
 * defaults to the account's (see `resolveAccountRegion`). Every call compares
 * the stored account with the one of the last call, before it is recorded:
 * another account ends the identity, and another region, or an account where
 * none was known, only drops the session answer. An account this tab has loaded
 * and stored since then is no change. Isolated operations get a client of their
 * own, which stores no region and moves no account once `signal` has aborted.
 */
export const authClient = async (
  params?:
    | { region?: string; isIsolated?: false }
    | { region?: string; isIsolated: true; signal?: AbortSignal }
): Promise<NucleumAuthClient> => {
  if (params?.isIsolated) {
    return createRegionalAuthClient(params.region ?? (await resolveAccountRegion()), {
      canStoreRegion: () => !params.signal?.aborted
    });
  }
  const { accountId, region } = await readAccountSnapshot(params?.region);
  const previousId = sharedAccountId ?? (accountId && account.get()?.userInfo?.id);
  sharedAccountId = accountId;
  if (previousId !== accountId || (sharedClient && sharedClient.region !== region)) {
    sharedClient = undefined;
    if (previousId && previousId !== accountId) invalidateAccountIdentity();
    else invalidateAuthSession();
  }
  if (!sharedClient) {
    sharedClient = {
      region,
      client: fenceSignOut(createRegionalAuthClient(region, { reuseSession: true }))
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", invalidateSessionOnVisibility);
    }
  }
  sharedClient.client.setCurrentRegionId(region);
  return sharedClient.client;
};

/**
 * Reads the account all tabs share together with its region, or with `region`,
 * until two reads agree, so that both belong to one moment. An account that
 * cannot be read counts as the last one.
 */
async function readAccountSnapshot(region?: string) {
  const read = async () => {
    const stored = await clientStorage.get(ClientStorageKey.USER_INFO).catch(() => undefined);
    return {
      accountId:
        stored === undefined ? sharedAccountId : resolveStoredUserInformation(stored)?.id,
      region: region ?? (await resolveAccountRegion())
    };
  };
  let snapshot = await read();
  for (;;) {
    const next = await read();
    if (next.accountId === snapshot.accountId && next.region === snapshot.region) return next;
    snapshot = next;
  }
}

/** Drops the session answer and fences pending work that could still publish it. */
export function invalidateAuthSession(): void {
  sessionVersion += 1;
  sharedClient?.client.invalidateSession();
}

/** Fences checks that started before a sign-in, sign-out or account switch. */
export function invalidateAccountIdentity(): void {
  accountIdentityVersion += 1;
  invalidateAuthSession();
}

/** Ends the identity on every sign-out path, so no earlier check can publish it. */
function fenceSignOut(client: NucleumAuthClient): NucleumAuthClient {
  return {
    ...client,
    async signOut(input) {
      invalidateAccountIdentity();
      try {
        return await client.signOut(input);
      } finally {
        invalidateAccountIdentity();
      }
    }
  };
}

function invalidateSessionOnVisibility(): void {
  if (document.visibilityState === "visible") invalidateAuthSession();
}

function createRegionalAuthClient(
  region: string,
  {
    canStoreRegion = () => true,
    reuseSession = false
  }: { canStoreRegion?: () => boolean; reuseSession?: boolean } = {}
): NucleumAuthClient {
  const client = createAuthFnRegionalClient({
    defaultRegionId: region,
    resolveBaseUrl: resolveAuthFnBaseUrl,
    storage: createNucleusRegionStorage(canStoreRegion),
    cacheTtlMs: REGION_CACHE_TTL_MS,
    clientOptions: {
      cookiePrefix: resolveAccountCookiePrefix(region),
      credentials: "include",
      sessionReuse: reuseSession ? { maxAgeMs: 60_000 } : undefined,
      bearerToken: shouldUseAuthFnBearerSession()
        ? async () =>
            (await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)) ??
            undefined
        : undefined,
      onRequestMetric: emitAccountNetworkMetric
    },
    onRegionChanged: async (event) => {
      if (!canStoreRegion()) return;
      await Promise.all([
        clientStorage.set(ClientStorageKey.REGION, event.toRegionId),
        moveConfirmedRegion(event, canStoreRegion)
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
 * as it is, and so does a sign-out, or `canStoreRegion` no longer holding, while
 * the stored account is read or written. The loaded account moves only once the
 * stored one has. A sign-out in another tab between that read and the write is
 * not noticed.
 */
async function moveConfirmedRegion(
  event: { identifier: string; toRegionId: string },
  canStoreRegion: () => boolean
) {
  const current = account.get()?.userInfo;
  if (
    !current?.email ||
    current.region === event.toRegionId ||
    normalizeIdentifier(current.email) !== event.identifier
  ) {
    return;
  }
  const canMove = () =>
    canStoreRegion() && account.get()?.userInfo?.id === current.id;
  try {
    const stored = resolveStoredUserInformation(
      await clientStorage.get(ClientStorageKey.USER_INFO)
    );
    if (!canMove()) return;
    if (stored?.id === current.id) {
      await clientStorage.set(ClientStorageKey.USER_INFO, {
        ...stored,
        region: event.toRegionId
      });
    }
    if (!canMove()) return;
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

/** Builds transport auth without waiting for shared session identity bookkeeping. */
export async function createNucleumAuthFnTransportAuth(
  input: AuthFnTransportAuthOptions = {}
): Promise<HttpTransportAuthProvider> {
  return (await authClient({ isIsolated: true })).createTransportAuth({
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
    if (response.status === 401) {
      invalidateAuthSession();
      if (!token) return { kind: "not-authfn" as const };
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.ok || !result.data?.session) {
      return {
        kind: "failed" as const,
        status: response.status,
        error: result?.error
      };
    }

    invalidateAccountIdentity();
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

/** A refused session check is an answer itself; any other 401 calls for a new check. */
function emitAccountNetworkMetric(metric: AuthFnClientRequestMetric) {
  if (metric.status === 401 && metric.path !== "/session") invalidateAuthSession();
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
  sharedClient = undefined;
  sharedAccountId = undefined;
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

/**
 * Resolves the stored session. Once `signal` aborts (a sign-out or a newer
 * resolution), what AuthFn returns later, including a region it resolves, is
 * neither stored nor cleared, and every result returned after the abort is
 * signed out, including a stored-session (cached-cloud or offline-only)
 * result whose storage read spanned the abort. A check that stays overtaken for
 * the same account keeps the stored session, as after a failed request.
 */
export async function resolveAuthSession(options?: {
  signal?: AbortSignal;
  fresh?: boolean;
}): Promise<AuthSessionResolution> {
  const resolution = await resolveSettledAuthSession(options);
  if (
    options?.signal?.aborted ||
    (resolution.status === "superseded" && resolution.identityChanged)
  ) {
    return { status: "signed-out", storedState: resolution.storedState };
  }
  if (resolution.status === "superseded") {
    const { storedState } = resolution;
    const error = new Error("The session check was superseded");
    return {
      status: canUseStoredCloudSession(storedState, error, true) ? "cached-cloud" : "unavailable",
      storedState,
      error
    };
  }
  return resolution;
}

/** Asks again, fresh and up to a limit, while a check is overtaken for the same account. */
async function resolveSettledAuthSession(options?: {
  signal?: AbortSignal;
  fresh?: boolean;
}): Promise<AuthSessionAttempt> {
  let resolution = await resolveAuthSessionAttempt(options);
  for (let rechecks = 0; rechecks < MAX_SESSION_RECHECKS; rechecks += 1) {
    if (resolution.status !== "superseded" || resolution.identityChanged) break;
    if (options?.signal?.aborted) break;
    resolution = await resolveAuthSessionAttempt(
      { ...options, fresh: true },
      resolution.identityVersion
    );
  }
  return resolution;
}

type AuthSessionAttempt = AuthSessionResolution | {
  status: "superseded";
  storedState: StoredAuthSessionState;
  identityChanged: boolean;
  identityVersion: number;
};

/**
 * Resolves a session while the caller, identity and reused answer are current.
 * A recheck passes the identity its first check had, and ends with it.
 */
async function resolveAuthSessionAttempt(
  options?: { signal?: AbortSignal; fresh?: boolean },
  recheckedIdentity?: number
): Promise<AuthSessionAttempt> {
  const storedState = await resolveStoredAuthSessionState();
  if (typeof window === "undefined") {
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

  let identityVersion = recheckedIdentity ?? accountIdentityVersion;
  let version = sessionVersion;
  const isCurrent = () =>
    !options?.signal?.aborted && version === sessionVersion;
  /** Compares the stored account again, so a change in another tab ends this check. */
  const isStillCurrent = async (checkedRegion?: string) => {
    if (isCurrent()) await authClient({ region: checkedRegion });
    return isCurrent();
  };
  const superseded = (
    identityChanged = identityVersion !== accountIdentityVersion
  ): AuthSessionAttempt => ({
    status: "superseded",
    storedState,
    identityChanged,
    identityVersion
  });
  try {
    const client = await authClient();
    const isOtherIdentity = !sharedClient || identityVersion !== accountIdentityVersion;
    if (client !== sharedClient?.client || (recheckedIdentity !== undefined && isOtherIdentity)) {
      return superseded(isOtherIdentity);
    }
    identityVersion = accountIdentityVersion;
    version = sessionVersion;
    const region = sharedClient.region;
    const session = await client.getSession(options);
    if (!(await isStillCurrent())) return superseded();
    if (!session.ok) {
      return resolveFailedAuthSession(storedState, session.error);
    }
    if (!session.data.session) {
      return resolveMissingAuthSession(storedState);
    }
    let activeSession = session.data.session;
    if (activeSession.primaryEmail) {
      const identifier = activeSession.primaryEmail;
      const lookupClient = createRegionalAuthClient(region, {
        canStoreRegion: isCurrent
      });
      let home = await lookupClient.resolveRegion({ identifier });
      if (home && home.regionId !== activeSession.regionId && isCurrent()) {
        home = await lookupClient.resolveRegion({ identifier, forceRefresh: true });
      }
      if (home) activeSession = { ...activeSession, regionId: home.regionId };
      if (!(await isStillCurrent(region))) return superseded();
    }
    await clientStorage.set(ClientStorageKey.USER, activeSession);
    if (!isCurrent()) return superseded();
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
    if (!isCurrent()) {
      return superseded();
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
  }
}

export async function performSessionCheck(): Promise<boolean | undefined> {
  const resolution = await resolveSettledAuthSession({ fresh: true });
  if (
    resolution.status === "authenticated" ||
    resolution.status === "offline-only" ||
    resolution.status === "cached-cloud"
  ) {
    return true;
  }
  if (resolution.status === "unavailable" || resolution.status === "superseded") {
    return undefined;
  }
  return false;
}

function createNucleusRegionStorage(canStoreRegion: () => boolean): AuthFnRegionStorage {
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
      if (!canStoreRegion()) return;
      map[normalizeIdentifier(identifier)] = value;
      await clientStorage.set(ClientStorageKey.USER_REGION_MAP, map);
    },
    async delete(identifier) {
      const map = await readRegionMap();
      if (!canStoreRegion()) return;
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
