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
import { parse } from "@21n/shared-utils/json.utils";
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
const MAX_PATH_SESSION_REQUESTS = 3;
/** The client that keeps the last session answer, and the stored account it was asked for. */
let keptSession: { actorId?: string; region: string; csrf?: string; client: NucleumAuthClient } | undefined;
let pendingSignOuts = 0;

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
 * signal aborts, and with `isAccountStored` it leaves the region stored for all
 * tabs alone once that is false. A shared instance it replaces is bound to neither.
 */
export const authClient = async (params?: {
  region?: string;
  isPreventCachedInstance?: boolean;
  isIsolated?: boolean;
  signal?: AbortSignal;
  isAccountStored?: () => Promise<boolean>;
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

  const { signal, isAccountStored } = params ?? {};
  const client = createRegionalAuthClient(region, { signal, isAccountStored });
  if (!params?.isIsolated) {
    authClientsMap.set(
      cacheKey,
      signal || isAccountStored ? createRegionalAuthClient(region) : client
    );
  }
  return client;
};

function createRegionalAuthClient(
  region: string,
  { signal, isAccountStored, sessionReuse }: {
    signal?: AbortSignal;
    isAccountStored?: () => Promise<boolean>;
    sessionReuse?: AuthFnClientOptions["sessionReuse"];
  } = {}
): NucleumAuthClient {
  const client = createAuthFnRegionalClient({
    defaultRegionId: region,
    resolveBaseUrl: resolveAuthFnBaseUrl,
    storage: createNucleusRegionStorage(signal),
    cacheTtlMs: REGION_CACHE_TTL_MS,
    clientOptions: {
      cookiePrefix: resolveAccountCookiePrefix(region),
      cookieAccessor: sessionReuse ? () => undefined : undefined,
      credentials: "include",
      sessionReuse,
      fetch: (input, init) => fetch(input, init),
      bearerToken: shouldUseAuthFnBearerSession()
        ? async () =>
            (await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)) ??
            undefined
        : undefined,
      onRequestMetric: emitAccountNetworkMetric
    },
    onRegionChanged: async (event) => {
      const isStored = !isAccountStored || (await isAccountStored().catch(() => false));
      if (signal?.aborted) return;
      await Promise.all([
        isStored && clientStorage.set(ClientStorageKey.REGION, event.toRegionId),
        moveConfirmedRegion(event, signal)
      ]);
    }
  });
  const { signOut } = client;
  client.signOut = async (input) => {
    pendingSignOuts += 1;
    invalidateAuthSession();
    try {
      return await signOut(input);
    } finally {
      pendingSignOuts -= 1;
    }
  };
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

/**
 * The answer to any change a client makes, such as a sign-in or sign-out, and
 * any 401 drop the kept answer. Sign-out also suspends reuse until it settles.
 */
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

/** Reads session state and drops a stale bearer token unless the read is read-only. */
export async function resolveStoredAuthSessionState(
  isReadOnly = false
): Promise<StoredAuthSessionState> {
  const shouldUseBearerSession = shouldUseAuthFnBearerSession();
  const authFnToken = shouldUseBearerSession
    ? ((await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)) ?? undefined)
    : undefined;
  if (!shouldUseBearerSession && !isReadOnly) {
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

/**
 * Shares a session answer for 60 seconds within one account, region and cookie.
 * This fence handles cookie changes so the SDK does not retry a joined request
 * separately from the path check's request limit.
 */
function getKeptSession(region: string, actorId: string | undefined) {
  if (pendingSignOuts > 0) return;
  const csrf = readAuthFnCsrfToken(region);
  if (keptSession?.region !== region || keptSession.actorId !== actorId || keptSession.csrf !== csrf) {
    keptSession = {
      actorId,
      region,
      csrf,
      client: createRegionalAuthClient(region, { sessionReuse: { maxAgeMs: 60_000 } })
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", invalidateOnVisibility);
    }
  }
  return keptSession;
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

function toActorId(id: unknown) {
  const actorId = String(id ?? "");
  return actorId.startsWith("user:") ? actorId : `user:${actorId}`;
}

/** The account stored for all tabs, including when only its session has been saved. */
async function readStoredAccount(): Promise<{ actorId?: string; region?: string }> {
  const info = resolveStoredUserInformation(await clientStorage.get(ClientStorageKey.USER_INFO));
  if (info) return { actorId: toActorId(info.id), region: info.region };
  const session = await clientStorage.get(ClientStorageKey.USER);
  if (!session) return {};
  try {
    const { actorId, regionId } = parse(session);
    return { actorId: toActorId(actorId), region: typeof regionId === "string" ? regionId : undefined };
  } catch {
    return { actorId: toActorId(undefined) };
  }
}

/**
 * A path check reconciles every answer with its original account and region.
 * A dropped or overtaken answer starts a fresh request, up to three in all.
 */
async function resolveUnfencedAuthSession(
  options?: { signal?: AbortSignal; fresh?: boolean },
  attempts = 0,
  hadAccount = false
): Promise<AuthSessionResolution> {
  const storedState = await resolveStoredAuthSessionState(attempts > 0);
  if (typeof window === "undefined" || (attempts > 0 && options?.signal?.aborted)) {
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
  const exhausted = attempts === MAX_PATH_SESSION_REQUESTS;
  if (!storedState.hasStoredCloudIdentity && (hadAccount || exhausted)) {
    return { status: "signed-out", storedState };
  }
  if (exhausted) {
    return { status: "unavailable", storedState, error: new Error("The stored account changed") };
  }
  if (canUseStoredCloudSession(storedState)) {
    return {
      status: "cached-cloud",
      storedState
    };
  }

  const pathChange = !options?.fresh && !storedState.shouldUseBearerSession;
  let accountAsked: string | undefined;
  let region: string | undefined;
  let answeredActorId: string | undefined;
  let answeredRegion: string | undefined;
  const startOver = () =>
    resolveUnfencedAuthSession(options, attempts + 1, Boolean(accountAsked));
  const isAccountStored = async (checkRegion = false) => {
    const stored = await readStoredAccount();
    const sameActor = stored.actorId === accountAsked;
    const sameSignIn = stored.actorId === answeredActorId && (!pathChange || !accountAsked);
    if (!sameActor && !sameSignIn) return false;
    const expectedRegion = sameActor ? region : answeredRegion ?? region;
    return !checkRegion || (stored.region ?? await resolveAccountRegion()) === expectedRegion;
  };
  try {
    if (pathChange) {
      const stored = await readStoredAccount();
      accountAsked = stored.actorId;
      region = stored.region ?? await resolveAccountRegion();
    }
    const reused = region && attempts === 0 ? getKeptSession(region, accountAsked) : undefined;
    const isKept = (allowClearedCookie = false) => {
      if (!reused) return true;
      if (reused !== keptSession) return false;
      const csrf = readAuthFnCsrfToken(reused.region);
      return reused.csrf === csrf || (allowClearedCookie && csrf === undefined);
    };
    const createClient = () => authClient({
      region,
      isPreventCachedInstance: true,
      signal: options?.signal,
      isAccountStored: storedState.shouldUseBearerSession ? undefined : isAccountStored
    });
    const requestClient = reused?.client ?? await createClient();
    const session = reused
      ? await requestClient.getSession({ signal: options?.signal })
      : await requestClient.getSession();
    if (options?.signal?.aborted) {
      return { status: "signed-out", storedState };
    }
    let activeSession = session.ok ? session.data.session : undefined;
    answeredActorId = activeSession ? toActorId(activeSession.actorId) : undefined;
    answeredRegion = activeSession?.regionId;
    if (pathChange && (!(await isAccountStored(true)) || (session.ok && !isKept(!activeSession)))) return startOver();
    if (options?.signal?.aborted) return { status: "signed-out", storedState };
    if (!session.ok) {
      return resolveFailedAuthSession(storedState, session.error);
    }
    if (!activeSession) {
      return resolveMissingAuthSession(storedState);
    }
    if (!pathChange) accountAsked = (await readStoredAccount()).actorId;
    if (activeSession.primaryEmail) {
      const client = reused ? await createClient() : requestClient;
      const identifier = activeSession.primaryEmail;
      let home = await client.resolveRegion({ identifier });
      if (home && home.regionId !== activeSession.regionId) {
        home = await client.resolveRegion({ identifier, forceRefresh: true });
      }
      if (home) activeSession = { ...activeSession, regionId: home.regionId };
    }
    const isStored = storedState.shouldUseBearerSession || (await isAccountStored());
    if (options?.signal?.aborted) {
      return { status: "signed-out", storedState };
    }
    if (pathChange && !(isStored && isKept())) return startOver();
    if (!isStored) {
      return { status: "unavailable", storedState, error: new Error("The stored account changed") };
    }
    if (reused && !accountAsked) reused.actorId = answeredActorId;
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
    if (pathChange && region && !(await isAccountStored(true).catch(() => false))) return startOver();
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
