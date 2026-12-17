import "fake-indexeddb/auto";
import { KV_RESOURCE_NAME } from "@datafn/client";
import { get, writable, type Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthogMock = vi.hoisted(() => {
  const state = { optedOut: false };
  return {
    state,
    init: vi.fn(),
    captureException: vi.fn(),
    opt_in_capturing: vi.fn(() => {
      state.optedOut = false;
    }),
    opt_out_capturing: vi.fn(() => {
      state.optedOut = true;
    }),
    has_opted_out_capturing: vi.fn(() => state.optedOut),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn()
  };
});
vi.mock("posthog-js", () => ({ default: posthogMock }));

import {
  createAnalyticsConsent,
  createDatafnAnalyticsPreferenceReader,
  resolveAnalyticsConsent,
  resolveStoredAnalyticsPreference,
  type AnalyticsConsentStatus,
  type AnalyticsPreferenceState
} from "@nucleum/composition/layers/telemetry/analytics-consent";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";

type Mode = "local-only" | "sync" | "sync-direct";

async function startDatafn(stored: Record<string, unknown> | null) {
  const env = `test-${crypto.randomUUID()}`;
  appStore.initializeProductInformation({ product: Product.NUCLEUM, env });
  const runtime = await initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.LOCAL },
    env,
    dapId: "analytics-consent",
    isOffline: false
  });
  if (stored) {
    await datafn.kv.set(Resource.globalPreferences, stored);
    await vi.waitFor(async () => {
      expect(await datafn.kv.get(Resource.globalPreferences)).toMatchObject(
        stored
      );
    });
  }
  return runtime;
}

/** The real DataFn runtime and kv, reported in `mode`. */
function readerFor(mode: Mode) {
  const real = get(datafnRuntime)!;
  const runtime = { ...real, mode };
  const reads: AnalyticsPreferenceState[] = [];
  const read = createDatafnAnalyticsPreferenceReader({
    getRuntime: () => (get(datafnRuntime) === real ? runtime : null),
    currentNamespace: () => datafn.currentNamespace(),
    readStoredPreferences: () => datafn.kv.get(Resource.globalPreferences)
  });
  return {
    runtime,
    reads,
    read: async (namespace: string) => {
      const state = await read(namespace);
      reads.push(state);
      return state;
    }
  };
}

describe("resolveAnalyticsConsent", () => {
  it("is on only for a stored opt-in that the app and current preference allow", () => {
    const input = {
      isAppAnalyticsEnabled: true,
      isAnonymousAnalyticsEnabled: true,
      storedPreference: "on" as const
    };
    expect(resolveAnalyticsConsent(input)).toBe(true);
    expect(
      resolveAnalyticsConsent({ ...input, isAppAnalyticsEnabled: undefined })
    ).toBe(false);
    expect(
      resolveAnalyticsConsent({ ...input, isAnonymousAnalyticsEnabled: false })
    ).toBe(false);
    for (const storedPreference of ["off", "unknown"] as const)
      expect(resolveAnalyticsConsent({ ...input, storedPreference })).toBe(
        false
      );
  });
});

describe("resolveStoredAnalyticsPreference", () => {
  it.each([
    [{ isAnonymousAnalyticsEnabled: false }, true, "off"],
    [{ isAnonymousAnalyticsEnabled: true }, false, "on"],
    [{ name: "" }, true, "on"],
    [{ name: "" }, false, "unknown"],
    [null, true, "on"],
    [null, false, "unknown"],
    [{ isAnonymousAnalyticsEnabled: "no" }, true, "unknown"],
    ["corrupt", true, "unknown"]
  ])("reads %j (missing record authoritative: %s) as %s", (stored, isAbsenceAuthoritative, state) => {
    expect(resolveStoredAnalyticsPreference(stored, isAbsenceAuthoritative)).toBe(
      state
    );
  });
});

describe("DataFn analytics preference reader (real DataFn kv)", () => {
  afterEach(async () => {
    await destroyNucleumDatafn();
  });

  it("reads a stored opt-out as off and never trusts a local-only runtime", async () => {
    const runtime = await startDatafn({ isAnonymousAnalyticsEnabled: false });
    expect(await readerFor("sync").read(runtime.namespace)).toBe("off");
    expect(await readerFor("sync-direct").read(runtime.namespace)).toBe("off");
    expect(await readerFor("local-only").read(runtime.namespace)).toBe(
      "unknown"
    );

    await datafn.kv.set(Resource.globalPreferences, {
      isAnonymousAnalyticsEnabled: true
    });
    await vi.waitFor(async () => {
      expect(await readerFor("sync").read(runtime.namespace)).toBe("on");
    });
    expect(await readerFor("local-only").read(runtime.namespace)).toBe(
      "unknown"
    );
  });

  it("uses the default for a missing record only once the kv clone is complete or the read is remote", async () => {
    const runtime = await startDatafn(null);
    expect(await readerFor("sync").read(runtime.namespace)).toBe("unknown");
    expect(await readerFor("sync-direct").read(runtime.namespace)).toBe("on");

    await runtime.storage!.setHydrationState(KV_RESOURCE_NAME, "ready");
    expect(await readerFor("sync").read(runtime.namespace)).toBe("on");
  });

  it("reports unknown for another namespace or a replaced runtime", async () => {
    const runtime = await startDatafn({ isAnonymousAnalyticsEnabled: true });
    const reader = readerFor("sync");
    expect(await reader.read("user:another-user")).toBe("unknown");

    const pending = reader.read(runtime.namespace);
    await destroyNucleumDatafn();
    expect(await pending).toBe("unknown");
  });
});

describe("analytics consent with PostHog (real DataFn kv)", () => {
  let disposeTelemetry: (() => void) | undefined;
  let installPosthogTelemetry: typeof import("@nucleum/client/runtime/telemetry/posthog").installPosthogTelemetry;

  beforeEach(async () => {
    vi.clearAllMocks();
    posthogMock.state.optedOut = false;
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "test-posthog-project-key");
    vi.resetModules();
    ({ installPosthogTelemetry } = await import(
      "@nucleum/client/runtime/telemetry/posthog"
    ));
  });

  afterEach(async () => {
    disposeTelemetry?.();
    disposeTelemetry = undefined;
    vi.unstubAllEnvs();
    await destroyNucleumDatafn();
  });

  /** Creates the consent signal with analytics allowed and records its values. */
  function subscribeConsent(
    status: Writable<AnalyticsConsentStatus>,
    readPreference: Parameters<
      typeof createAnalyticsConsent
    >[0]["readPreference"]
  ) {
    const isEnabled = createAnalyticsConsent({
      app: writable({ appData: { isAnalyticsEnabled: true } }),
      preferences: writable({ isAnonymousAnalyticsEnabled: true }),
      status,
      readPreference
    });
    const values: boolean[] = [];
    const unsubscribe = isEnabled.subscribe((value) => values.push(value));
    return { isEnabled, values, unsubscribe };
  }

  /**
   * Drives the consent signal through a DataFn start: idle, the starting
   * context, then a completed first sync. The in-memory preferences hold the
   * seed default (on) throughout, as they do before the stored record loads.
   */
  async function startConsent(mode: Mode) {
    const runtime = get(datafnRuntime)!;
    const reader = readerFor(mode);
    const status = writable<AnalyticsConsentStatus>({
      namespace: null,
      nucleumMode: null,
      lastSyncAt: null
    });
    const { isEnabled, values, unsubscribe } = subscribeConsent(
      status,
      reader.read
    );
    disposeTelemetry = installPosthogTelemetry(isEnabled, writable("/notes"));

    status.set({
      namespace: runtime.namespace,
      nucleumMode: mode,
      lastSyncAt: null
    });
    await vi.waitFor(() => expect(reader.reads.length).toBeGreaterThan(0));
    return { mode, runtime, reader, status, values, unsubscribe };
  }

  /** Marks the kv clone complete and reports the first finished sync. */
  async function completeFirstSync({
    mode,
    runtime,
    reader,
    status
  }: Awaited<ReturnType<typeof startConsent>>) {
    await runtime.storage!.setHydrationState(KV_RESOURCE_NAME, "ready");
    const readsBeforeSync = reader.reads.length;
    status.set({
      namespace: runtime.namespace,
      nucleumMode: mode,
      lastSyncAt: 1
    });
    return readsBeforeSync;
  }

  function expectAnalyticsNeverEnabled(values: boolean[]) {
    expect(values).not.toContain(true);
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.opt_in_capturing).not.toHaveBeenCalled();
  }

  async function runStartup(mode: Mode) {
    const started = await startConsent(mode);
    const { reader, values, unsubscribe } = started;
    const readsBeforeSync = await completeFirstSync(started);
    if (reader.reads.at(-1) === "unknown")
      await vi.waitFor(() =>
        expect(reader.reads.length).toBeGreaterThan(readsBeforeSync)
      );
    unsubscribe();
    return { values, reads: reader.reads };
  }

  it.each(["local-only", "sync", "sync-direct"] as const)(
    "never initialises or opts in for a stored opt-out in %s mode",
    async (mode) => {
      await startDatafn({ isAnonymousAnalyticsEnabled: false });
      const { values } = await runStartup(mode);

      expectAnalyticsNeverEnabled(values);
    }
  );

  it("never initialises in local-only mode, even for a stored opt-in", async () => {
    await startDatafn({ isAnonymousAnalyticsEnabled: true });
    const { values, reads } = await runStartup("local-only");

    expect(reads).not.toHaveLength(0);
    expectAnalyticsNeverEnabled(values);
  });

  it("initialises once the read finds a stored opt-in in sync mode", async () => {
    await startDatafn({ isAnonymousAnalyticsEnabled: true });
    await runStartup("sync");

    await vi.waitFor(() => expect(posthogMock.init).toHaveBeenCalledTimes(1));
  });

  it("waits for the kv clone before using the default when nothing is stored", async () => {
    await startDatafn(null);
    const { reads } = await runStartup("sync");

    expect(reads[0]).toBe("unknown");
    await vi.waitFor(() => expect(posthogMock.init).toHaveBeenCalledTimes(1));
  });

  it("treats a partial record merged before the kv clone loads as unknown until the stored opt-out arrives", async () => {
    const storage = (await startDatafn(null)).storage!;
    await vi.waitFor(async () => {
      expect(await storage.getHydrationState(KV_RESOURCE_NAME)).toBe("ready");
    });
    await datafn.kv.merge(Resource.globalPreferences, { theme: "dark" });
    await vi.waitFor(async () => {
      expect(await datafn.kv.get(Resource.globalPreferences)).toMatchObject({
        theme: "dark"
      });
    });
    await storage.setHydrationState(KV_RESOURCE_NAME, "hydrating");
    const started = await startConsent("sync");
    const { reader, values, unsubscribe } = started;
    expect(reader.reads).toEqual(["unknown"]);

    await datafn.kv.set(Resource.globalPreferences, {
      theme: "dark",
      isAnonymousAnalyticsEnabled: false
    });
    await completeFirstSync(started);
    await vi.waitFor(() => expect(reader.reads.at(-1)).toBe("off"));
    unsubscribe();

    expectAnalyticsNeverEnabled(values);
  });

  it("ignores an older read that settles after a newer one", async () => {
    const resolvers: Array<(state: AnalyticsPreferenceState) => void> = [];
    const status = writable<AnalyticsConsentStatus>({
      namespace: "user:first",
      nucleumMode: "sync",
      lastSyncAt: 1
    });
    const { values, unsubscribe } = subscribeConsent(
      status,
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        })
    );
    status.set({ namespace: "user:second", nucleumMode: "sync", lastSyncAt: 1 });

    resolvers.at(-1)!("off");
    for (const resolve of resolvers.slice(0, -1)) resolve("on");
    await Promise.resolve();
    await Promise.resolve();
    unsubscribe();

    expect(values).not.toContain(true);
  });

  it.each([
    { stale: "unknown", staleSettlesFirst: true },
    { stale: "off", staleSettlesFirst: false }
  ] as const)(
    "reads again after a sync that completes while the first read is pending (superseded read settles $stale)",
    async ({ stale, staleSettlesFirst }) => {
      const resolvers: Array<(state: AnalyticsPreferenceState) => void> = [];
      const status = writable<AnalyticsConsentStatus>({
        namespace: "user:first",
        nucleumMode: "sync",
        lastSyncAt: null
      });
      const { values, unsubscribe } = subscribeConsent(
        status,
        () =>
          new Promise((resolve) => {
            resolvers.push(resolve);
          })
      );
      const pending = resolvers.splice(0);
      expect(pending).not.toHaveLength(0);

      status.set({ namespace: "user:first", nucleumMode: "sync", lastSyncAt: 1 });
      expect(resolvers).toHaveLength(1);
      const settleStale = () => {
        for (const resolve of pending) resolve(stale);
      };
      if (staleSettlesFirst) settleStale();
      resolvers[0]("on");
      if (!staleSettlesFirst) settleStale();
      await Promise.resolve();
      await Promise.resolve();
      unsubscribe();

      expect(values.at(-1)).toBe(true);
    }
  );
});
