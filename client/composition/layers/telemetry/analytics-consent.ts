import { KV_RESOURCE_NAME, type DatafnStorageAdapter } from "@datafn/client";
import { readable, writable, type Readable } from "svelte/store";

/** Namespace confirmed by the mounted user layer after registering its analytics identity. */
export const analyticsAccountNamespace = writable<string | null>(null);

/** The DataFn status fields that identify the context preferences are read from. */
export type AnalyticsConsentStatus = {
  namespace: string | null;
  nucleumMode: string | null;
  lastSyncAt: number | null;
};

/** What a completed read of the stored preferences established. */
export type AnalyticsPreferenceState = "on" | "off" | "unknown";

/** Inputs that decide whether product analytics may run for the current user. */
export type AnalyticsConsentInput = {
  isAppAnalyticsEnabled: unknown;
  isAnonymousAnalyticsEnabled: unknown;
  storedPreference: AnalyticsPreferenceState;
};

/**
 * True only when the app enables analytics, a completed read of the user's
 * stored preferences for the active DataFn context found analytics on, and
 * the current in-memory preference has not turned it off since.
 */
export function resolveAnalyticsConsent(input: AnalyticsConsentInput) {
  return (
    input.isAppAnalyticsEnabled === true &&
    input.storedPreference === "on" &&
    input.isAnonymousAnalyticsEnabled !== false
  );
}

/**
 * Reads a stored preferences record. A missing record, or a record without
 * the field, means the default (on) only when the read could see every
 * stored record (`isAbsenceAuthoritative`); otherwise it is unknown, since a
 * partial record merged locally before the clone loads may hide an opt-out.
 */
export function resolveStoredAnalyticsPreference(
  stored: unknown,
  isAbsenceAuthoritative: boolean
): AnalyticsPreferenceState {
  if (stored === null || stored === undefined)
    return isAbsenceAuthoritative ? "on" : "unknown";
  if (typeof stored !== "object" || Array.isArray(stored)) return "unknown";
  const value = (stored as { isAnonymousAnalyticsEnabled?: unknown })
    .isAnonymousAnalyticsEnabled;
  if (value === false) return "off";
  if (value === true) return "on";
  return value === undefined && isAbsenceAuthoritative ? "on" : "unknown";
}

type AnalyticsPreferenceRuntime = {
  namespace: string;
  mode: string;
  storage?: Pick<DatafnStorageAdapter, "getHydrationState"> | null;
};

/**
 * Builds the reader of the stored analytics preference for the active DataFn
 * runtime. Analytics only runs against a remote account (sync or direct
 * mode), like the GA and Clarity layer: a local-only runtime may be an
 * offline cloud account whose saved choice is only on the server. In sync
 * mode a missing record counts only once the local `kv` clone is complete;
 * in direct mode the read goes to the server.
 */
export function createDatafnAnalyticsPreferenceReader(deps: {
  getRuntime: () => AnalyticsPreferenceRuntime | null;
  currentNamespace: () => string | null | undefined;
  readStoredPreferences: () => Promise<unknown>;
}) {
  return async (namespace: string): Promise<AnalyticsPreferenceState> => {
    const runtime = deps.getRuntime();
    const isCurrent = () =>
      deps.getRuntime() === runtime &&
      runtime?.namespace === namespace &&
      deps.currentNamespace() === namespace;
    if (!runtime || !isCurrent()) return "unknown";
    if (runtime.mode !== "sync" && runtime.mode !== "sync-direct")
      return "unknown";
    try {
      const isAbsenceAuthoritative =
        runtime.mode === "sync-direct" ||
        (await runtime.storage?.getHydrationState(KV_RESOURCE_NAME)) ===
          "ready";
      const stored = await deps.readStoredPreferences();
      if (!isCurrent()) return "unknown";
      return resolveStoredAnalyticsPreference(stored, isAbsenceAuthoritative);
    } catch {
      return "unknown";
    }
  };
}

/**
 * Builds the analytics consent signal. It stays false until a read of the
 * stored preferences for the current DataFn namespace and mode completes. It
 * reads again when the in-memory preferences change, or after a sync while
 * the answer is unknown or a read is still pending (that read may have looked
 * before the sync), and ignores a read that a newer one superseded. A failed
 * read counts as unknown.
 */
export function createAnalyticsConsent(stores: {
  app: Readable<{ appData?: { isAnalyticsEnabled?: boolean } } | null>;
  preferences: Readable<{ isAnonymousAnalyticsEnabled?: boolean } | null>;
  status: Readable<AnalyticsConsentStatus>;
  readPreference: (namespace: string) => Promise<AnalyticsPreferenceState>;
}): Readable<boolean> {
  return readable(false, (set) => {
    let isAppAnalyticsEnabled: unknown;
    let isAnonymousAnalyticsEnabled: unknown;
    let contextKey: string | null = null;
    let namespace: string | null = null;
    let lastSyncAt: number | null = null;
    let read: { key: string; state: AnalyticsPreferenceState } | null = null;
    let isReadPending = false;
    let generation = 0;

    const publish = () =>
      set(
        resolveAnalyticsConsent({
          isAppAnalyticsEnabled,
          isAnonymousAnalyticsEnabled,
          storedPreference:
            read && read.key === contextKey ? read.state : "unknown"
        })
      );

    function readStoredPreference() {
      const id = ++generation;
      const key = contextKey;
      isReadPending = Boolean(key && namespace);
      publish();
      if (!key || !namespace) return;
      const settle = (state: AnalyticsPreferenceState) => {
        if (id !== generation) return;
        isReadPending = false;
        read = { key, state };
        publish();
      };
      stores.readPreference(namespace).then(settle, () => settle("unknown"));
    }

    const unsubscribers = [
      stores.app.subscribe(($app) => {
        isAppAnalyticsEnabled = $app?.appData?.isAnalyticsEnabled;
        publish();
      }),
      stores.status.subscribe(($status) => {
        const key = $status.namespace
          ? `${$status.namespace}|${$status.nucleumMode}`
          : null;
        const hasSynced = lastSyncAt !== $status.lastSyncAt;
        lastSyncAt = $status.lastSyncAt;
        if (key !== contextKey) {
          contextKey = key;
          namespace = $status.namespace;
          read = null;
          readStoredPreference();
        } else if (
          hasSynced &&
          (isReadPending || read?.state === "unknown")
        ) {
          readStoredPreference();
        }
      }),
      stores.preferences.subscribe(($preferences) => {
        isAnonymousAnalyticsEnabled = $preferences?.isAnonymousAnalyticsEnabled;
        readStoredPreference();
      })
    ];
    return () => {
      generation += 1;
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  });
}
