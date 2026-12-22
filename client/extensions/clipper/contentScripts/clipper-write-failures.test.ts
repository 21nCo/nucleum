import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Placement } from "@21n/ui/elements/direction.enum";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

const mocks = vi.hoisted(() => ({
  extensionDatafn: vi.fn(),
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    warn: vi.fn()
  }
}));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: mocks.logger
}));
vi.mock("@nucleum/extensions/extension.store", () => ({
  DatafnExtensionMethod: {
    SELECT_MANY: "selectMany",
    SELECT: "select",
    MUTATION: "mutation",
    KV_MERGE: "kvMerge"
  },
  extensionDatafn: mocks.extensionDatafn
}));
vi.mock("@plasmohq/messaging", () => ({ sendToBackground: vi.fn() }));
vi.mock("@nucleum/client/runtime/connectivity", () => ({
  determineIfOffline: vi.fn(async () => false)
}));
vi.mock("@nucleum/client/runtime/account/session-token", () => ({
  resolveToken: vi.fn(async () => null)
}));
vi.mock("@21n/shared-utils/browser-environment", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isExtensionEnvironment: () => true
}));

import { performHttpNetworkOperation } from "@nucleum/client/runtime/network/http-operation";
import { feedbackPane } from "@nucleum/extensions/clipper/contentScripts/feedback-pane.store";
import { toolbarState } from "@nucleum/extensions/clipper/contentScripts/toolbar.store";
import { webpage } from "@nucleum/extensions/clipper/contentScripts/webpage.store";

const failure = new Error("fake write failure");
const notesFailedFeedback = {
  message: "Notes failed to save",
  type: AlertType.ERROR
};
const page = { url: "https://example.test/", title: "Fake page", id: "node:fake" };

function countNoteErrors() {
  const shown: unknown[] = [];
  const unsubscribe = feedbackPane.subscribe((state) => {
    if (state.isShown && state.feedback) shown.push(state.feedback);
  });
  return { shown, unsubscribe };
}

describe("clipper write failures", () => {
  const unhandled = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.extensionDatafn.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal("chrome", {
      runtime: { id: "fake-runtime", sendMessage: vi.fn() },
      storage: { local: { get: vi.fn(async () => ({})) } },
      tabs: { sendMessage: vi.fn() }
    });
    webpage.set({ ...page, clips: [], notes: "" });
    feedbackPane.reset();
    vi.clearAllMocks();
    process.on("unhandledRejection", unhandled);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", unhandled);
    vi.unstubAllGlobals();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("opens the feedback pane with one error when a changed page note is not saved", async () => {
    mocks.extensionDatafn.mockRejectedValue(failure);
    const { shown, unsubscribe } = countNoteErrors();

    webpage.set({ ...page, clips: [], notes: "Fake note" });
    await vi.advanceTimersByTimeAsync(0);
    unsubscribe();

    expect(shown).toEqual([notesFailedFeedback]);
    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: failure })
    );
  });

  it("shows one error when a page note typed in the open pane is not saved", async () => {
    feedbackPane.toggle({ isUserInitiated: true });
    mocks.extensionDatafn.mockRejectedValue(failure);
    const { shown, unsubscribe } = countNoteErrors();

    await expect(webpage.persistPageNotes("Fake note")).resolves.toBeUndefined();
    unsubscribe();

    expect(shown).toEqual([notesFailedFeedback]);
    expect(feedbackPane.get().isUserInitiated).toBe(true);
    expect(webpage.get().notes).toBe("");
    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: failure })
    );
  });

  it("leaves the error to the side panel when the page note came from there", async () => {
    mocks.extensionDatafn.mockRejectedValue(failure);

    await expect(
      webpage.persistPageNotes("Fake note", { isFromSidePanel: true })
    ).rejects.toBe(failure);

    expect(feedbackPane.get().isShown).toBe(false);
  });

  it.each([
    ["open", () => toolbarState.toggle(false), { isOpen: false }],
    ["hidden", () => toolbarState.toggleVisibility(true), { isHidden: true }],
    [
      "position",
      () => toolbarState.changePosition(Placement.Left),
      { position: Placement.Left }
    ]
  ])("logs a failed save of the toolbar %s state", async (_name, act, patch) => {
    mocks.extensionDatafn.mockImplementation(async ({ method }) => {
      if (method === "kvMerge") throw failure;
      return [];
    });

    act();
    await vi.advanceTimersByTimeAsync(200);

    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ patch, error: failure })
    );
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it.each([
    ["opening the toolbar", () => toolbarState.toggle(true)],
    ["showing the toolbar", () => toolbarState.toggleVisibility(false)]
  ])("logs a failed page refresh after %s", async (_name, act) => {
    mocks.extensionDatafn.mockImplementation(async ({ method }) => {
      if (method === "selectMany") throw failure;
      return { ok: true };
    });

    act();
    await vi.advanceTimersByTimeAsync(200);

    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: failure })
    );
  });

  it("logs both failed refreshes when the tab changes", async () => {
    mocks.extensionDatafn.mockRejectedValue(failure);

    webpage.onContextChange({
      url: "https://example.test/next",
      title: "Fake next page"
    } as chrome.tabs.Tab);
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.logger.error).toHaveBeenCalledTimes(2);
    for (const [entry] of mocks.logger.error.mock.calls) {
      expect(entry).toMatchObject({ error: failure });
    }
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it("logs a failed sign-out relay and still completes the request", async () => {
    const response = new Response("{}", { status: 200 });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(
      performHttpNetworkOperation({
        url: "https://example.test/api",
        method: "POST",
        headers: {},
        body: "{}"
      })
    ).resolves.toBe(response);
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        error: expect.objectContaining({
          message: "Unable to resolve content script tab id"
        })
      })
    );
  });
});
