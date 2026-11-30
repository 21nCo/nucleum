import { derived, type Readable } from "svelte/store";
import type { UserPreferencesSource } from "@nucleum/shared-state/preferences/user-preferences.store";

type AnalyticsConsentStatus = {
  namespace: string | null;
  nucleumMode: string | null;
  mode: string;
  lastSyncAt: number | null;
};

/** Inputs that decide whether product analytics may run for the current user. */
export type AnalyticsConsentInput = {
  isAppAnalyticsEnabled: unknown;
  isAnonymousAnalyticsEnabled: unknown;
  source: UserPreferencesSource | null;
  status: AnalyticsConsentStatus;
};

/**
 * True only when the app enables analytics and the user's own preference has
 * resolved to on. The preference counts as unknown, and so off, until DataFn
 * delivers it for the active user namespace: from a stored record, or from the
 * default once local-only storage or the first sync has nothing stored.
 */
export function resolveAnalyticsConsent(input: AnalyticsConsentInput) {
  const { source, status } = input;
  if (input.isAppAnalyticsEnabled !== true) return false;
  if (!status.nucleumMode || !status.namespace) return false;
  if (!source || source.namespace !== status.namespace) return false;
  const isResolved =
    source.isStored ||
    status.mode === "local-only" ||
    status.lastSyncAt !== null;
  return isResolved && input.isAnonymousAnalyticsEnabled !== false;
}

/** Builds the analytics consent signal from the app, preference and DataFn stores. */
export function createAnalyticsConsent(stores: {
  app: Readable<{ appData?: { isAnalyticsEnabled?: boolean } } | null>;
  preferences: Readable<{ isAnonymousAnalyticsEnabled?: boolean } | null>;
  source: Readable<UserPreferencesSource | null>;
  status: Readable<AnalyticsConsentStatus>;
}): Readable<boolean> {
  return derived(
    [stores.app, stores.preferences, stores.source, stores.status],
    ([$app, $preferences, $source, $status]) =>
      resolveAnalyticsConsent({
        isAppAnalyticsEnabled: $app?.appData?.isAnalyticsEnabled,
        isAnonymousAnalyticsEnabled: $preferences?.isAnonymousAnalyticsEnabled,
        source: $source,
        status: $status
      })
  );
}
