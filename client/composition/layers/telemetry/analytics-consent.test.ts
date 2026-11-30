import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthogMock = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => true)
}));
vi.mock("posthog-js", () => ({ default: posthogMock }));

import {
  createAnalyticsConsent,
  resolveAnalyticsConsent,
  type AnalyticsConsentInput
} from "@nucleum/composition/layers/telemetry/analytics-consent";
import { installPosthogTelemetry } from "@nucleum/client/runtime/telemetry/posthog";

const USER_NAMESPACE = "test-user-namespace";
const idleStatus = {
  namespace: null,
  nucleumMode: null,
  mode: "local-only",
  lastSyncAt: null
};
const startingStatus = {
  namespace: USER_NAMESPACE,
  nucleumMode: "sync",
  mode: "sync",
  lastSyncAt: null
};
const syncedStatus = { ...startingStatus, lastSyncAt: 1 };

function consent(overrides: Partial<AnalyticsConsentInput>) {
  return resolveAnalyticsConsent({
    isAppAnalyticsEnabled: true,
    isAnonymousAnalyticsEnabled: true,
    source: { namespace: USER_NAMESPACE, isStored: true },
    status: syncedStatus,
    ...overrides
  });
}

describe("resolveAnalyticsConsent", () => {
  it("is on for a stored opt-in when the app enables analytics", () => {
    expect(consent({})).toBe(true);
  });

  it("is off when the app disables analytics or the user opted out", () => {
    expect(consent({ isAppAnalyticsEnabled: undefined })).toBe(false);
    expect(consent({ isAnonymousAnalyticsEnabled: false })).toBe(false);
  });

  it("is off while preferences have not loaded for the user namespace", () => {
    expect(consent({ source: null, status: idleStatus })).toBe(false);
    expect(
      consent({
        source: { namespace: "bootstrap", isStored: false },
        status: idleStatus
      })
    ).toBe(false);
    expect(
      consent({
        source: { namespace: "previous-namespace", isStored: true },
        status: startingStatus
      })
    ).toBe(false);
  });

  it("does not trust the default before the first sync could deliver a stored value", () => {
    expect(
      consent({
        source: { namespace: USER_NAMESPACE, isStored: false },
        status: startingStatus
      })
    ).toBe(false);
  });

  it("uses the default once nothing is stored after sync or in local-only mode", () => {
    const source = { namespace: USER_NAMESPACE, isStored: false };
    expect(consent({ source, status: syncedStatus })).toBe(true);
    expect(
      consent({
        source,
        status: {
          ...startingStatus,
          nucleumMode: "local-only",
          mode: "local-only"
        }
      })
    ).toBe(true);
  });
});

describe("analytics consent with PostHog", () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "test-posthog-project-key");
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.unstubAllEnvs();
  });

  it("never initialises or opts in a user whose stored preference is off, even with cached app data on", () => {
    const app = writable({ appData: { isAnalyticsEnabled: true } });
    const preferences = writable({ isAnonymousAnalyticsEnabled: true });
    const source = writable<{
      namespace: string | null;
      isStored: boolean;
    } | null>(null);
    const status = writable<AnalyticsConsentInput["status"]>(idleStatus);
    const isEnabled = createAnalyticsConsent({
      app,
      preferences,
      source,
      status
    });
    dispose = installPosthogTelemetry(isEnabled, writable("/notes"));

    source.set({ namespace: "bootstrap", isStored: false });
    status.set(startingStatus);
    source.set({ namespace: USER_NAMESPACE, isStored: false });
    preferences.set({ isAnonymousAnalyticsEnabled: false });
    source.set({ namespace: USER_NAMESPACE, isStored: true });
    status.set(syncedStatus);

    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.opt_in_capturing).not.toHaveBeenCalled();
  });
});
