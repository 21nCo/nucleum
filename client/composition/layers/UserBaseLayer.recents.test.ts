import { render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const emptyComponent = vi.hoisted(() => () => ({ default: () => {} }));

vi.mock("@nucleum/datafn/datafn.store", async (original) => ({
  ...(await original<object>()),
  initializeNucleumDatafn: vi
    .fn()
    .mockResolvedValue({ mode: "sync-direct", namespace: "fake-namespace" })
}));
vi.mock("@nucleum/persistence/device-id", async (original) => ({
  ...(await original<object>()),
  getDapId: vi.fn().mockResolvedValue("fake-device")
}));
vi.mock(
  "@nucleum/surfaces/settings/data-recovery/legacy-data-recovery.svelte",
  () => ({
    createLegacyDataRecovery: () => ({
      prepare: async () => false,
      isCloudUploadPending: false
    })
  })
);
vi.mock("@nucleum/composition/layers/telemetry/user-identity", () => ({
  initializeUserConfig: () => () => {}
}));
vi.mock("@21n/shared-utils/idle-callback", async (original) => ({
  ...(await original<object>()),
  safeRequestIdleCallback: () => {}
}));
vi.mock("../configure-hosts", () => ({ installApplicationHosts: () => () => {} }));
vi.mock("./UserLayout.svelte", emptyComponent);
vi.mock("../AppLoadingView.svelte", emptyComponent);
vi.mock("@nucleum/surfaces/help/diagnostics/Diagnostics.svelte", emptyComponent);
vi.mock("@nucleum/shell/overlays/ModalLayer.svelte", emptyComponent);
vi.mock("@nucleum/composition/layers/telemetry/AnalyticsLayer.svelte", emptyComponent);
vi.mock("@nucleum/surfaces/commandBar/ContextActionKeys.svelte", emptyComponent);
vi.mock("@nucleum/shell/shortcuts/ShortcutRunner.svelte", emptyComponent);
vi.mock("@nucleum/surfaces/help/support/Intercom.svelte", emptyComponent);
vi.mock("@nucleum/shell/layers/DynamicMetadataLayer.svelte", emptyComponent);
vi.mock("@nucleum/surfaces/help/errors/PageError.svelte", emptyComponent);
vi.mock(
  "@nucleum/surfaces/settings/data-recovery/LegacyLocalDataRecoveryGate.svelte",
  emptyComponent
);

import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import context from "@nucleum/client/runtime/context.store";
import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { appLoadingState } from "@nucleum/shared-state/app-context/app.store";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import UserBaseLayer from "./UserBaseLayer.svelte";

beforeEach(() => {
  account.update((value) => ({ ...value, dataMode: UserDataMode.LOCAL }));
  context.update((value) => ({ ...value, isSheet: true }));
});

afterEach(() => vi.restoreAllMocks());

it("starts without reading recent records and drops those of an earlier session", async () => {
  recentsStore.add(
    { id: "node:earlier" },
    { type: Resource.node, timestamp: new Date(1000) }
  );
  const query = vi.spyOn(datafn, "query").mockResolvedValue([]);
  const table = vi.spyOn(datafn, "table");
  const onReady = vi.fn();
  render(UserBaseLayer, { onReady });
  await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  expect(get(appLoadingState).isBaseLoaded).toBe(true);
  expect(query).not.toHaveBeenCalled();
  expect(table).not.toHaveBeenCalled();
  expect(recentsStore.get()).toEqual({ recents: [], isInitialized: false });
});
