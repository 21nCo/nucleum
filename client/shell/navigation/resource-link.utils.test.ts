import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { writeText, success, error } = vi.hoisted(() => ({
  writeText: vi.fn(),
  success: vi.fn(),
  error: vi.fn()
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { success, error }
}));
vi.mock("@nucleum/shared-state/resources/active-resource.store", () => ({
  copyActiveResourceContents: vi.fn(),
  updateActiveResource: vi.fn()
}));
vi.mock("@nucleum/shared-state/resources/bulkedit.store", () => ({
  bulkEditStore: {}
}));
vi.mock("@nucleum/features/records/bulk-editor", () => ({
  BulkEditor: class {}
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({ datafn: {} }));

import { ResourceActions } from "@nucleum/features/records/resource.actions";
import {
  configureResourceActionHost,
  type ResourceActionHost
} from "@nucleum/shared-state/resources/resource-action-host";
import { resolveAccountBaseUrl } from "@nucleum/client/runtime/account/network";
import { copyResourceLinkToClipboard } from "./resource-link.utils";

const path = "/?page=node%3Afake-record&max=true";

function visit(address: string, nativeConfig?: NucleumNativeConfig) {
  const { protocol, host, hostname } = new URL(address);
  vi.stubGlobal("location", { protocol, host, hostname });
  vi.stubGlobal("window", {
    location: { protocol, host, hostname },
    __NUCLEUM_NATIVE_CONFIG__: nativeConfig
  });
}

function runCopyLink() {
  return new ResourceActions({
    id: "node:fake-record",
    createdAt: 0,
    updatedAt: 0
  })
    .copyLink()
    .callback?.();
}

describe("Copy link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    configureResourceActionHost({
      copyLink: copyResourceLinkToClipboard
    } as unknown as ResourceActionHost);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    {
      page: "an https page",
      address: "https://app.example.test/home",
      packagedHost: "packaged.example.test",
      expected: `https://app.example.test${path}`
    },
    {
      page: "a local http page",
      address: "http://localhost:5999/home",
      packagedHost: "packaged.example.test",
      expected: `http://localhost:5999${path}`
    },
    {
      page: "a packaged app",
      address: "tauri://localhost/index.html",
      packagedHost: "packaged.example.test",
      expected: `https://packaged.example.test${path}`
    },
    {
      page: "an extension whose host setting has a scheme",
      address: "chrome-extension://fakeextensionid/popup.html",
      packagedHost: "https://packaged.example.test",
      expected: `https://packaged.example.test${path}`
    }
  ])("copies the full address on $page", async (row) => {
    visit(row.address);
    vi.stubEnv("VITE_HOST", row.packagedHost);
    await runCopyLink();
    expect(writeText.mock.calls).toEqual([[row.expected]]);
    expect(success.mock.calls).toEqual([["Link copied to clipboard"]]);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    { build: "without a host setting", packagedHost: undefined },
    {
      build: "with a different host setting",
      packagedHost: "other.example.test"
    }
  ])("uses the native app's web address in a build $build", async (row) => {
    visit("tauri://localhost/index.html", {
      webOrigin: "https://web.example.test"
    });
    vi.stubEnv("VITE_HOST", row.packagedHost);
    await runCopyLink();
    expect(writeText.mock.calls).toEqual([[`https://web.example.test${path}`]]);
    expect(success.mock.calls).toEqual([["Link copied to clipboard"]]);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    {
      build: "without a host setting",
      packagedHost: undefined,
      expected: `https://web.example.test${path}`
    },
    {
      build: "with a local host and port",
      packagedHost: "local.example.test:8443",
      expected: `https://local.example.test:8443${path}`
    }
  ])("copies the Mac app's link address in a build $build", async (row) => {
    visit("tauri://localhost/index.html", {
      linkOrigin: "https://web.example.test"
    });
    vi.stubEnv("VITE_HOST", row.packagedHost);
    await runCopyLink();
    expect(writeText.mock.calls).toEqual([[row.expected]]);
    expect(success.mock.calls).toEqual([["Link copied to clipboard"]]);
    expect(error).not.toHaveBeenCalled();
  });

  it("leaves the account server alone when the Mac app sends a link address", () => {
    vi.stubEnv("VITE_HOST", undefined);
    vi.stubEnv("VITE_ACCOUNT_BASE_URL", undefined);
    vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", undefined);
    visit("tauri://localhost/index.html", {
      linkOrigin: "https://fakeproduct.21n.dev"
    });
    expect(resolveAccountBaseUrl("insouth")).toBe("http://localhost:3000");
  });

  it("confirms only after the clipboard accepts the link", async () => {
    visit("https://app.example.test/home");
    let accept = () => {};
    writeText.mockReturnValue(
      new Promise<void>((resolve) => {
        accept = resolve;
      })
    );
    const copied = runCopyLink();
    await Promise.resolve();
    expect(success).not.toHaveBeenCalled();
    accept();
    await copied;
    expect(success).toHaveBeenCalledOnce();
  });

  it("shows one error and no success when the clipboard refuses", async () => {
    visit("https://app.example.test/home");
    writeText.mockRejectedValue(new Error("denied"));
    await runCopyLink();
    expect(success).not.toHaveBeenCalled();
    expect(error.mock.calls).toEqual([["Couldn't copy the link"]]);
  });
});
