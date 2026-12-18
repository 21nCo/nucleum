import { describe, expect, it, vi } from "vitest";

const { stores, readable } = vi.hoisted(() => ({
  stores: { mode: "sync", isSheet: false, setPosthogUserIdentity: vi.fn() },
  readable: (read: () => unknown) => ({
    subscribe(run: (value: unknown) => void) {
      run(read());
      return () => {};
    }
  })
}));
vi.mock("@nucleum/client/runtime/account/account.store", () => ({
  default: readable(() => ({
    dataMode: stores.mode === "local-only" ? "CLOUD" : undefined,
    userInfo: { id: "00000000-0000-4000-8000-000000000001", region: "eu" }
  }))
}));
vi.mock("@nucleum/client/runtime/context.store", () => ({
  default: readable(() => ({ isSheet: stores.isSheet }))
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  nucleumDatafnStatus: readable(() => ({ nucleumMode: stores.mode }))
}));
vi.mock("@nucleum/client/runtime/telemetry/posthog", () => ({
  setPosthogUserIdentity: stores.setPosthogUserIdentity
}));

import { initializeUserConfig } from "@nucleum/composition/layers/telemetry/user-identity";

describe("initializeUserConfig", () => {
  it.each([
    ["sync", false, true],
    ["sync-direct", false, true],
    ["local-only", false, true],
    ["local", false, false],
    ["sync", true, false]
  ])(
    "hands a %s account (sheet %s) to the consent-gated PostHog install: %s",
    async (mode, isSheet, identifies) => {
      stores.setPosthogUserIdentity.mockClear();
      Object.assign(stores, { mode, isSheet });
      await initializeUserConfig();

      expect(stores.setPosthogUserIdentity).toHaveBeenCalledTimes(
        identifies ? 1 : 0
      );
      if (identifies)
        expect(stores.setPosthogUserIdentity).toHaveBeenCalledWith({
          id: "00000000-0000-4000-8000-000000000001",
          properties: { region: "eu" }
        });
    }
  );

  it("returns the release of the identity it hands over", () => {
    const release = vi.fn();
    stores.setPosthogUserIdentity.mockReturnValueOnce(release);
    Object.assign(stores, { mode: "sync", isSheet: false });

    initializeUserConfig()();

    expect(release).toHaveBeenCalledTimes(1);
  });
});
