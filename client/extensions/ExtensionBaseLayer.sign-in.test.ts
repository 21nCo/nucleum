import { mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Extension } from "@nucleum/client/config/product.type";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import ExtensionBaseLayer from "@nucleum/extensions/ExtensionBaseLayer.svelte";

const mocks = vi.hoisted(() => ({
  storage: {
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined)
  },
  sessionInit: vi.fn(async () => undefined)
}));

vi.mock("@nucleum/composition/configure-hosts", () => ({
  installApplicationHosts: () => () => undefined
}));
vi.mock("@nucleum/client/runtime/account/session-token", () => ({
  resolveToken: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/client/runtime/account/account.store", async () => {
  const { readable } = await import("svelte/store");
  return { default: readable({}) };
});
vi.mock("@nucleum/surfaces/account/account-session", () => ({
  accountSession: {
    init: mocks.sessionInit,
    checkIfSessionExpired: vi.fn(async () => false)
  }
}));
vi.mock(
  "@nucleum/extensions/ExtensionThemeBase.svelte",
  async () => import("@tests/fixtures/components/EmptyStub.svelte")
);
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: vi.fn() }
}));
vi.mock("@nucleum/persistence/client-storage", () => ({
  clientStorage: mocks.storage
}));
vi.mock("@21n/ui/icons/icon.store", () => ({
  cleanExtensionSprites: vi.fn(),
  extensionSprites: new Map()
}));
vi.mock("@nucleum/extensions/iconSvgSheetTextResolver", () => ({
  resolveIconSvgSheetText: () => undefined
}));
vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appStore: { initializeProductInformation: vi.fn() }
}));
vi.mock("@nucleum/datafn/resource.utils", () => ({
  isRecordId: () => true,
  removeDuplicatesFilter: () => true
}));
vi.mock("@nucleum/extensions/extension.store", () => ({
  ExtensionStore: { getInstance: () => undefined }
}));

const userInfo = { id: "test-user" };

describe("ExtensionBaseLayer sign-in messages", () => {
  let layer: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PLASMO_PUBLIC_APP_URL", undefined);
  });

  afterEach(async () => {
    if (layer) await unmount(layer);
    layer = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /**
   * Mounts the layer on a page and posts a sign-in there. The first storage
   * write of an accepted sign-in happens before this resolves.
   */
  async function postSignIn(
    pageUrl: string,
    source: MessageEventSource | null = window
  ) {
    const onLogin = vi.fn();
    vi.stubGlobal("location", new URL(pageUrl));
    layer = mount(ExtensionBaseLayer, {
      target: document.body,
      props: {
        id: "test-extension",
        extention: Extension.MEMOTRON_CLIPPER,
        product: { product: "memotron", env: "live" },
        onLogin
      }
    });
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    onLogin.mockClear();
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        origin: window.location.origin,
        data: { type: "signin", token: { token: "test-token", userInfo } }
      })
    );
    return onLogin;
  }

  it.each([
    "https://web.memotron.app/ext/login",
    "https://pre.memotron.app/ext/login",
    "https://memotron.21n.dev/ext/login",
    "https://local.memotron.app/ext/login",
    "https://local.memotron.app:8443/ext/login"
  ])("stores the sign-in posted by %s", async (pageUrl) => {
    const onLogin = await postSignIn(pageUrl);

    await vi.waitFor(() => expect(mocks.sessionInit).toHaveBeenCalledOnce());
    expect(mocks.storage.set).toHaveBeenCalledWith(
      ClientStorageKey.AUTHFN_TOKEN,
      "test-token"
    );
    expect(mocks.storage.set).toHaveBeenCalledWith(
      ClientStorageKey.USER_INFO,
      userInfo
    );
    expect(onLogin.mock.calls[0][0].detail).toEqual({ code: 1 });
  });

  it.each([
    "https://memotron.io/",
    "https://memotron.org/",
    "https://x.memotron.com/"
  ])("ignores a sign-in posted by %s", async (pageUrl) => {
    vi.stubEnv("NODE_ENV", "development");
    const onLogin = await postSignIn(pageUrl);

    expect(mocks.storage.set).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
    expect(mocks.sessionInit).not.toHaveBeenCalled();
  });

  it("ignores a sign-in posted from another window", async () => {
    const onLogin = await postSignIn("https://web.memotron.app/", null);

    expect(mocks.storage.set).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
  });
});
