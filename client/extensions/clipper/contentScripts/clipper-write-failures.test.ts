import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Placement } from "@21n/ui/elements/direction.enum";
import type { IClip } from "@nucleum/features/memory/node/node.type";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

const mocks = vi.hoisted(() => ({
  extensionDatafn: vi.fn(),
  noteBox: {} as { onDebouncedChange?: () => Promise<void> },
  emptyComponent: () =>
    import("../../../../tests/fixtures/components/EmptyStub.svelte"),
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
vi.mock(
  "@nucleum/extensions/clipper/feedbackPane/FeedbackPaneBase.svelte",
  () => ({
    default: (anchor: Node, props: { children?: (anchor: Node) => void }) => {
      props.children?.(anchor);
      return {};
    }
  })
);
vi.mock(
  "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte",
  () => ({
    default: (_anchor: Node, props: typeof mocks.noteBox) => {
      mocks.noteBox.onDebouncedChange = props.onDebouncedChange;
      return {};
    }
  })
);
vi.mock(
  "@nucleum/extensions/clipper/LinkBoxOnClipper.svelte",
  mocks.emptyComponent
);
vi.mock(
  "@nucleum/features/memory/common/linkbox/LinkItems.svelte",
  mocks.emptyComponent
);
vi.mock(
  "@nucleum/shell/notifications/InlineFeedbackText.svelte",
  mocks.emptyComponent
);
vi.mock("@21n/ui/compositions/files/FileView.svelte", mocks.emptyComponent);
vi.mock(
  "@nucleum/features/memory/node/thumbnail/NodeThumbnailTweetPreview.svelte",
  mocks.emptyComponent
);
vi.mock(
  "@nucleum/features/memory/node/thumbnail/NodeThumbnailSocialPostPreview.svelte",
  mocks.emptyComponent
);

import FeedbackPane from "@nucleum/extensions/clipper/feedbackPane/feedbackPane.svelte";
import { performHttpNetworkOperation } from "@nucleum/client/runtime/network/http-operation";
import { feedbackPane } from "@nucleum/extensions/clipper/contentScripts/feedback-pane.store";
import { toolbarState } from "@nucleum/extensions/clipper/contentScripts/toolbar.store";
import { webpage } from "@nucleum/extensions/clipper/contentScripts/webpage.store";

const failure = new Error("fake write failure");
const notesFailedFeedback = {
  message: "Notes failed to save",
  type: AlertType.ERROR
};
const clipSavedFeedback = { message: "Clip saved!", type: AlertType.SUCCESS };
const page = {
  url: "https://example.test/",
  title: "Fake page",
  id: "node:fake"
};

function countNoteErrors() {
  const shown: unknown[] = [];
  const unsubscribe = feedbackPane.subscribe((state) => {
    if (
      state.isShown &&
      typeof state.feedback === "object" &&
      state.feedback.type === AlertType.ERROR
    ) {
      shown.push(state.feedback);
    }
  });
  return { shown, unsubscribe };
}

function holdNextWrite() {
  let reject: (error: Error) => void = () => {};
  mocks.extensionDatafn.mockReturnValueOnce(
    new Promise((_resolve, rejectWrite) => {
      reject = rejectWrite;
    })
  );
  return (error: Error) => reject(error);
}

function changePage() {
  webpage.onContextChange({
    url: "https://example.test/next",
    title: "Fake next page"
  } as chrome.tabs.Tab);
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

  it.each([
    ["stays open", false],
    ["closes during the save", true]
  ])(
    "shows one error when a typed page note is not saved and the pane %s",
    async (_name, closes) => {
      feedbackPane.toggle({ isUserInitiated: true });
      const pane = mount(FeedbackPane, { target: document.body });
      flushSync();
      mocks.extensionDatafn.mockRejectedValue(failure);
      const { shown, unsubscribe } = countNoteErrors();

      const saved = mocks.noteBox.onDebouncedChange?.();
      if (closes) {
        feedbackPane.reset();
        await unmount(pane);
      }
      await saved;
      unsubscribe();
      if (!closes) await unmount(pane);

      expect(shown).toEqual([notesFailedFeedback]);
      expect(feedbackPane.get().isShown).toBe(true);
      expect(feedbackPane.get().isUserInitiated ?? false).toBe(!closes);
      expect(webpage.get().notes).toBe("");
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error: failure })
      );
    }
  );

  it.each([
    ["page", changePage, { isShown: false, feedback: "" }],
    [
      "clip",
      () =>
        feedbackPane.focus(
          { id: "node:fake-clip" } as IClip,
          clipSavedFeedback
        ),
      { isShown: true, feedback: clipSavedFeedback }
    ]
  ])(
    "keeps the feedback of the next %s when an earlier page note is not saved",
    async (_name, changeContext, expected) => {
      const rejectSave = holdNextWrite();
      webpage.set({ ...page, clips: [], notes: "Fake note" });
      await vi.advanceTimersByTimeAsync(0);
      changeContext();

      rejectSave(failure);
      await vi.advanceTimersByTimeAsync(0);

      expect(feedbackPane.get()).toMatchObject(expected);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error: failure })
      );
    }
  );

  it.each([
    [
      "a clip is focused",
      () =>
        feedbackPane.focus(
          { id: "node:fake-clip" } as IClip,
          clipSavedFeedback
        ),
      { isShown: true, feedback: clipSavedFeedback }
    ],
    ["the page changes", changePage, { isShown: false, feedback: "" }],
    [
      "the page address changes under an open pane",
      () =>
        webpage.set({
          ...page,
          url: "https://example.test/next",
          clips: [],
          notes: ""
        }),
      { isShown: true, feedback: "" }
    ]
  ])(
    "shows no error for a typed page note that is not saved after %s",
    async (_name, changeContext, expected) => {
      feedbackPane.toggle({ isUserInitiated: true });
      const pane = mount(FeedbackPane, { target: document.body });
      flushSync();
      const rejectSave = holdNextWrite();
      const { shown, unsubscribe } = countNoteErrors();

      const saved = mocks.noteBox.onDebouncedChange?.();
      expect(feedbackPane.get().feedback).toEqual({
        message: "Saving notes...",
        type: AlertType.PROGRESS
      });
      await vi.advanceTimersByTimeAsync(0);
      changeContext();
      rejectSave(failure);
      await saved;
      unsubscribe();
      await unmount(pane);

      expect(shown).toEqual([]);
      expect(feedbackPane.get()).toMatchObject(expected);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error: failure })
      );
    }
  );

  it("does not reopen the pane on the next page when a typed page note is not saved", async () => {
    const rejectSave = holdNextWrite();
    const saved = webpage.persistPageNotes("Fake note");
    changePage();

    rejectSave(failure);

    await expect(saved).resolves.toBeUndefined();
    expect(feedbackPane.get().isShown).toBe(false);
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
  ])(
    "logs a failed save of the toolbar %s state",
    async (_name, act, patch) => {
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
    }
  );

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

  describe("saves that resolve with a failed result", () => {
    const cause = { message: "fake refused write" };

    it("opens the feedback pane with one error when a changed page note is refused", async () => {
      const refused = { ok: false, errors: [cause] };
      mocks.extensionDatafn.mockResolvedValue(refused);
      const { shown, unsubscribe } = countNoteErrors();

      webpage.set({ ...page, clips: [], notes: "Fake note" });
      await vi.advanceTimersByTimeAsync(0);
      unsubscribe();

      expect(shown).toEqual([notesFailedFeedback]);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          error: expect.objectContaining({ cause: refused })
        })
      );
    });

    it("shows one error and keeps the old note when a typed page note is refused", async () => {
      feedbackPane.toggle({ isUserInitiated: true });
      const pane = mount(FeedbackPane, { target: document.body });
      flushSync();
      mocks.extensionDatafn.mockResolvedValue({ ok: false, errors: [cause] });
      const { shown, unsubscribe } = countNoteErrors();

      await mocks.noteBox.onDebouncedChange?.();
      unsubscribe();
      await unmount(pane);

      expect(shown).toEqual([notesFailedFeedback]);
      expect(webpage.get().notes).toBe("");
      expect(mocks.logger.error).toHaveBeenCalledOnce();
    });

    it.each([
      ["open", () => toolbarState.toggle(false), { isOpen: false }],
      ["hidden", () => toolbarState.toggleVisibility(true), { isHidden: true }],
      [
        "position",
        () => toolbarState.changePosition(Placement.Left),
        { position: Placement.Left }
      ]
    ])(
      "logs the cause once for the toolbar %s state",
      async (_name, act, patch) => {
        mocks.extensionDatafn.mockImplementation(async ({ method }) =>
          method === "kvMerge" ? { ok: false, error: cause } : []
        );

        act();
        await vi.advanceTimersByTimeAsync(200);

        expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ patch, error: cause })
        );
      }
    );
  });

  it("keeps a page note saved after a page change out of the next page", async () => {
    let finishSave: (result: unknown) => void = () => {};
    mocks.extensionDatafn.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSave = resolve;
      })
    );
    const result = { ok: true };
    const saved = webpage.persistPageNotes("Fake note");
    webpage.set({
      url: "https://example.test/next",
      title: "Fake next page",
      id: "node:fake-next",
      clips: [],
      notes: ""
    });
    const relay = vi.mocked(chrome.runtime.sendMessage);
    relay.mockClear();

    finishSave(result);

    await expect(saved).resolves.toBe(result);
    expect(webpage.get()).toMatchObject({ id: "node:fake-next", notes: "" });
    expect(relay).not.toHaveBeenCalled();
  });

  it("logs a failed sign-out relay and still completes the request", async () => {
    const response = new Response("{}", { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response)
    );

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
