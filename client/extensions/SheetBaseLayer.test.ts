import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SheetBaseLayer from "./SheetBaseLayer.svelte";
import { Extension } from "@nucleum/client/config/product.type";

const embedOAuthSignin = vi.hoisted(() => vi.fn());

vi.mock("@nucleum/client/app.css", () => ({}));
vi.mock("@nucleum/composition/configure-hosts", () => ({
  installApplicationHosts: () => () => {}
}));
vi.mock(
  "@nucleum/shell/layers/themeLayer/ThemeLayer.svelte",
  async () => import("@tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/extensions/SheetDebugLogs.svelte",
  async () => import("@tests/fixtures/components/EmptyStub.svelte")
);
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: vi.fn() }
}));
vi.mock("@nucleum/client/runtime/account/account.store", async () => {
  const { readable } = await import("svelte/store");
  return { default: readable({}) };
});
vi.mock("@nucleum/surfaces/account/account-session", () => ({
  accountSession: {
    init: vi.fn(),
    embedOAuthSignin,
    checkIfSessionExpired: vi.fn()
  }
}));
vi.mock("@nucleum/persistence/device-id", () => ({
  getDapId: vi.fn(async () => "test-device")
}));
vi.mock("@nucleum/persistence/client-storage", () => ({
  clientStorage: { get: vi.fn() }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", async () => {
  const { readable } = await import("svelte/store");
  return { appStore: readable({}) };
});
vi.mock("@nucleum/shared-state/appearance/appearance.store", async () => {
  const { readable } = await import("svelte/store");
  return { appearance: readable({ colorScheme: {} }) };
});
vi.mock("@nucleum/client/runtime/context.store", async () => {
  const { writable } = await import("svelte/store");
  return { default: writable({}) };
});
vi.mock("@nucleum/client/runtime/embed/embed.utils", () => ({
  pingParent: vi.fn()
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  initializeNucleumDatafn: vi.fn(),
  pullDatafnNow: vi.fn()
}));

function sendMessage(
  payload: Record<string, unknown>,
  from: { source?: Window | null; origin?: string } = {}
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "SWIFT_MESSAGE", payload: JSON.stringify(payload) },
      source: window,
      origin: window.location.origin,
      ...from
    })
  );
}

const otherSenders = [
  { name: "another window", from: { source: null } },
  { name: "another origin", from: { origin: "https://other.example" } }
];

let sheet: ReturnType<typeof mount> | undefined;

function renderSheet() {
  sheet = mount(SheetBaseLayer, {
    target: document.body,
    props: { extension: Extension.MEMOTRON_SHARE }
  });
  flushSync();
}

beforeEach(() => {
  embedOAuthSignin.mockReset();
  window.history.replaceState(null, "", "/");
});

afterEach(async () => {
  if (sheet) await unmount(sheet);
  sheet = undefined;
});

describe("share sheet sign-in", () => {
  const tokenMessage = {
    type: "SHARE_EXTENSION_AUTH_TOKEN",
    token: "test-api-token"
  };

  it.each(otherSenders)("keeps to its own sign-in message: $name", async ({ from }) => {
    renderSheet();
    sendMessage({ ...tokenMessage, token: "test-other-token" }, from);
    sendMessage(tokenMessage);

    await vi.waitFor(() =>
      expect(embedOAuthSignin).toHaveBeenCalledWith("test-api-token")
    );
    expect(embedOAuthSignin).not.toHaveBeenCalledWith("test-other-token");
  });

  it("signs in with a start-up token", async () => {
    window.history.replaceState(
      null,
      "",
      "/sheet?token=test-api-token&source=share_extension"
    );
    renderSheet();

    expect(window.location.search).toBe("?source=share_extension");
    await vi.waitFor(() =>
      expect(embedOAuthSignin).toHaveBeenCalledWith("test-api-token")
    );
  });
});
