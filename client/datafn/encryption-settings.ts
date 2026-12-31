import {
  createDatafnClient,
  type DatafnE2eeConfig,
  type DatafnHttpTransportOptions
} from "@datafn/client";
import { nucleumDatafnSchema } from "@nucleum/schema";
import type { NucleumDatafnE2eeSettings } from "@nucleum/datafn/e2ee.type";
import {
  DATAFN_E2EE_KV_KEY,
  datafnE2eeState,
  getCachedDatafnE2eeProvider,
  getLocalDatafnE2eeSettings,
  persistDatafnE2eeSettings,
  unlockDatafnE2eeSettings
} from "@nucleum/datafn/datafnE2ee.store";

import { authClient } from "@nucleum/client/runtime/account/auth";
import { generateDatafnId } from "./record-id";
import { isRateLimitError, resolveRetryDelay } from "./rate-limit";
import { compareObjects } from "@21n/shared-utils/obj.utils";

type RemoteE2eeMetadataContext = {
  clientId: string;
  namespace: string;
  remoteUrl: string;
  http: DatafnHttpTransportOptions;
};

function createRemoteE2eeMetadataClient(input: RemoteE2eeMetadataContext) {
  return createDatafnClient({
    schema: nucleumDatafnSchema,
    clientId: input.clientId,
    namespace: input.namespace,
    sync: {
      mode: "sync",
      remote: input.remoteUrl,
      http: input.http,
      offlinability: false,
      crossTab: false,
      ws: false
    },
    temporal: { timezone: "user" },
    generateId: generateDatafnId
  });
}

function isDatafnE2eeSettings(
  value: unknown
): value is NucleumDatafnE2eeSettings {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === 1 &&
    typeof (value as { enabled?: unknown }).enabled === "boolean"
  );
}

function requestDatafnE2eePassword(message: string) {
  if (typeof window === "undefined" || typeof window.prompt !== "function") {
    throw new Error("E2EE password is required");
  }
  const password = window.prompt(message);
  if (!password) throw new Error("E2EE password is required");
  return password;
}

/** The most tries of one start: the five waits add up to just over the one-minute rate window when the server names no time. */
const MAX_SETTINGS_TRIES = 6;

/** Resolves with `work`, or with nothing once `signal` says that nobody needs it any more. */
function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal) {
  return new Promise<T | undefined>((resolve, reject) => {
    const stop = () => resolve(undefined);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
    void work.then(resolve, reject).finally(() => signal?.removeEventListener("abort", stop));
  });
}

/**
 * Throws unless the browser is signed in to the account of `namespace`, also
 * when the server refuses to say over its rate limit. A question that fails
 * otherwise stops only a start that has waited, the one `refusal` is from.
 */
async function assertSignedInTo(namespace: string, refusal: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const question = authClient().then((client) => client.getSession()).catch(() => undefined);
  const session = await unlessAborted(question, signal);
  signal?.throwIfAborted();
  if (session?.ok) {
    const userId = session.data.session?.actorId;
    if (userId && `user:${String(userId).replace(/^user:/, "")}` === namespace) return;
    throw refusal ?? new Error("The account is not signed in");
  }
  const details = session?.error.details;
  if (session?.error.code === "AUTHFN_RATE_LIMITED" || details?.status === 429)
    throw Object.assign(new Error("Too many requests"), { code: "RATE_LIMITED", details });
  if (refusal) throw refusal;
}

/**
 * Retries only rate refusals until TIDY-1200 and TIDY-1046 adopt DataFn's retry.
 * Each try asks who is signed in before and after it reads, so no wait stands
 * between the setting and its two checks.
 */
async function readSettingsPastRateLimit(
  metadataClient: ReturnType<typeof createRemoteE2eeMetadataClient>,
  namespace: string,
  signal?: AbortSignal
) {
  let refusal: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      await assertSignedInTo(namespace, refusal, signal);
      const settings = await metadataClient.kv.get<NucleumDatafnE2eeSettings>(
        DATAFN_E2EE_KV_KEY
      );
      await assertSignedInTo(namespace, refusal, signal);
      return settings;
    } catch (error) {
      if (error === refusal || !isRateLimitError(error) || attempt === MAX_SETTINGS_TRIES) throw error;
      refusal ??= error;
      const delay = resolveRetryDelay(error, attempt);
      await unlessAborted(new Promise((resolve) => setTimeout(resolve, delay)), signal);
      signal?.throwIfAborted();
    }
  }
}

/**
 * Reads encryption metadata through a temporary metadata client and always
 * disposes it. A read refused over the rate limit is tried again a few times,
 * until `signal` says that nobody needs the answer any more.
 */
export async function readRemoteDatafnE2eeSettings(input: {
  dapId: string;
  namespace: string;
  remoteUrl: string;
  http: DatafnHttpTransportOptions;
  signal?: AbortSignal;
}) {
  const metadataClient = createRemoteE2eeMetadataClient({
    ...input,
    clientId: input.dapId
  });
  try {
    const settings = await readSettingsPastRateLimit(
      metadataClient,
      input.namespace,
      input.signal
    );
    return isDatafnE2eeSettings(settings) ? settings : null;
  } finally {
    await metadataClient.destroy();
  }
}

/** Writes encryption metadata after checking the optional recovery precondition. */
export async function writeRemoteDatafnE2eeSettings(
  input: RemoteE2eeMetadataContext & {
    settings: NucleumDatafnE2eeSettings;
    expectedSettings?: NucleumDatafnE2eeSettings | null;
    signal?: AbortSignal;
  }
) {
  const metadataClient = createRemoteE2eeMetadataClient(input);
  try {
    if ("expectedSettings" in input) {
      const currentSettings =
        await metadataClient.kv.get<NucleumDatafnE2eeSettings>(
          DATAFN_E2EE_KV_KEY
        );
      input.signal?.throwIfAborted();
      if (!compareObjects(currentSettings, input.expectedSettings)) {
        throw new Error("Remote DataFn E2EE settings changed during recovery");
      }
    }
    const result = await metadataClient.kv.set(
      DATAFN_E2EE_KV_KEY,
      input.settings
    );
    if (!result.ok) throw result.error;
  } finally {
    await metadataClient.destroy();
  }
}

/** Clears the recovery marker while retaining the encryption settings. */
export function clearDatafnE2eeRecovery(
  settings: NucleumDatafnE2eeSettings
): NucleumDatafnE2eeSettings {
  const restored = { ...settings };
  delete restored.recoveryRequired;
  return restored;
}

/** Resolves and unlocks encryption settings against remote authority. */
export async function resolveDatafnE2eeConfig(input: {
  namespace: string;
  remoteSettings: NucleumDatafnE2eeSettings | null;
  hasRemoteSettingsAuthority: boolean;
}): Promise<{
  settings: NucleumDatafnE2eeSettings | null;
  config?: DatafnE2eeConfig;
}> {
  const localSettings = await getLocalDatafnE2eeSettings(input.namespace);
  if (
    input.hasRemoteSettingsAuthority &&
    input.remoteSettings?.enabled === false &&
    localSettings?.enabled
  ) {
    throw new Error("Local and remote E2EE settings are inconsistent");
  }
  const settings = input.hasRemoteSettingsAuthority
    ? (input.remoteSettings ?? (localSettings?.enabled ? localSettings : null))
    : localSettings;

  if (!settings?.enabled) {
    datafnE2eeState.set({ enabled: false, unlocked: false, keyRef: null });
    return { settings: settings ?? null };
  }

  const cachedProvider = await getCachedDatafnE2eeProvider(settings);
  if (cachedProvider) {
    await persistDatafnE2eeSettings(input.namespace, settings);
    return {
      settings,
      config: { enabled: true, provider: cachedProvider }
    };
  }

  const password = requestDatafnE2eePassword("Enter your E2EE password");
  const provider = await unlockDatafnE2eeSettings(
    settings,
    password,
    input.namespace
  );
  if (!provider) throw new Error("Unable to unlock E2EE");
  return {
    settings,
    config: { enabled: true, provider }
  };
}
