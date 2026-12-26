import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IClip } from "@nucleum/features/memory/node/node.type";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

const mocks = vi.hoisted(() => ({
  isTouchDevice: false,
  emptyComponent: () =>
    import("../../../../tests/fixtures/components/EmptyStub.svelte")
}));

vi.mock("@21n/shared-utils/browser-platform", () => ({
  detectTouchDevice: () => mocks.isTouchDevice
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    warn: vi.fn()
  }
}));
vi.mock("@nucleum/extensions/extension.store", () => ({
  DatafnExtensionMethod: {
    SELECT_MANY: "selectMany",
    SELECT: "select",
    MUTATION: "mutation",
    KV_MERGE: "kvMerge"
  },
  extensionDatafn: vi.fn(async () => ({ ok: true }))
}));
vi.mock("@plasmohq/messaging", () => ({ sendToBackground: vi.fn() }));
vi.mock("@nucleum/client/runtime/connectivity", () => ({
  determineIfOffline: vi.fn(async () => false)
}));
vi.mock("@nucleum/client/runtime/account/session-token", () => ({
  resolveToken: vi.fn(async () => null)
}));
vi.mock("@nucleum/extensions/clipper/LinkBoxOnClipper.svelte", () => ({
  default: (anchor: Node, props: { onFocus?: () => void }) => {
    const input = document.createElement("input");
    input.setAttribute("data-testid", "fake-link-box");
    input.addEventListener("focus", () => props.onFocus?.());
    anchor.parentNode?.insertBefore(input, anchor);
    return {};
  }
}));
vi.mock(
  "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte",
  () => ({
    default: (anchor: Node, props: { onFocus?: () => void }) => {
      const box = document.createElement("div");
      box.tabIndex = 0;
      box.setAttribute("data-testid", "fake-notes-box");
      box.addEventListener("focus", () => props.onFocus?.());
      anchor.parentNode?.insertBefore(box, anchor);
      return {};
    }
  })
);
vi.mock("@nucleum/features/memory/common/linkbox/LinkItems.svelte", () => ({
  default: (anchor: Node) => {
    const first = document.createElement("a");
    first.href = "#fake-1";
    first.setAttribute("data-testid", "fake-link-item-1");
    first.textContent = "Fake link 1";
    const second = document.createElement("a");
    second.href = "#fake-2";
    second.setAttribute("data-testid", "fake-link-item-2");
    second.textContent = "Fake link 2";
    anchor.parentNode?.insertBefore(first, anchor);
    anchor.parentNode?.insertBefore(second, anchor);
    return {};
  }
}));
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
import { feedbackPane } from "@nucleum/extensions/clipper/contentScripts/feedback-pane.store";
import { webpage } from "@nucleum/extensions/clipper/contentScripts/webpage.store";

const fakeClip = { id: "node:fake-clip", links: [] } as unknown as IClip;
const clipSavedFeedback = { message: "Clip saved!", type: AlertType.SUCCESS };

let mounted: Record<string, unknown> | undefined;
let outsideControl: HTMLAnchorElement;

function mountPane() {
  mounted = mount(FeedbackPane, { target: document.body });
  flushSync();
  const dialog = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Memotron clipper"]'
  );
  if (!dialog) throw new Error("Feedback pane dialog did not render");
  return dialog;
}

function getControl(testId: string) {
  const control = document.querySelector<HTMLElement>(
    `[data-testid="${testId}"]`
  );
  if (!control) throw new Error(`Missing test control ${testId}`);
  return control;
}

function moveFocus(from: HTMLElement | null, to: HTMLElement) {
  if (from) {
    from.dispatchEvent(
      new FocusEvent("blur", { bubbles: false, relatedTarget: to })
    );
    from.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: to })
    );
  }
  to.focus();
  to.dispatchEvent(
    new FocusEvent("focusin", { bubbles: true, relatedTarget: from })
  );
  flushSync();
}

describe("feedback pane keyboard pause", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.isTouchDevice = false;
    Element.prototype.animate ??= () =>
      ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
    document.body.innerHTML = "";
    outsideControl = document.createElement("a");
    outsideControl.href = "#outside";
    outsideControl.textContent = "Outside";
    document.body.append(outsideControl);
    webpage.set({
      url: "https://example.test/",
      title: "Fake page",
      id: "node:fake-page",
      clips: [],
      notes: ""
    });
    feedbackPane.reset();
  });

  afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it.each([
    ["link box", "fake-link-box"],
    ["notes box", "fake-notes-box"]
  ])(
    "clears the running auto-close timer when focusing the %s after feedbackPane.focus",
    (_label, testId) => {
      feedbackPane.focus(fakeClip, clipSavedFeedback);
      mountPane();

      vi.advanceTimersByTime(2000);
      expect(feedbackPane.get().isShown).toBe(true);

      const control = getControl(testId);
      moveFocus(null, control);

      vi.advanceTimersByTime(6000);
      expect(feedbackPane.get().isShown).toBe(true);
      expect(feedbackPane.get().isUserInitiated).toBe(true);

      moveFocus(control, outsideControl);
      vi.advanceTimersByTime(6000);
      expect(feedbackPane.get().isShown).toBe(true);
    }
  );

  it.each([
    [
      "feedbackPane.focus with unset isPreventAutoClose",
      () => feedbackPane.focus(fakeClip, clipSavedFeedback)
    ],
    [
      "page save completion with isPreventAutoClose set to false",
      () => {
        feedbackPane.onPageSaveStart("Saving...");
        feedbackPane.onPageSaved("Page saved!");
      }
    ]
  ])(
    "pauses auto-close while focus is on inner controls and resumes on focusout after %s",
    (_label, openPane) => {
      openPane();
      mountPane();

      const firstItem = getControl("fake-link-item-1");
      const secondItem = getControl("fake-link-item-2");

      vi.advanceTimersByTime(2000);
      moveFocus(null, firstItem);

      vi.advanceTimersByTime(5000);
      expect(feedbackPane.get().isShown).toBe(true);

      moveFocus(firstItem, secondItem);
      vi.advanceTimersByTime(5000);
      expect(feedbackPane.get().isShown).toBe(true);

      moveFocus(secondItem, outsideControl);
      vi.advanceTimersByTime(3999);
      expect(feedbackPane.get().isShown).toBe(true);

      vi.advanceTimersByTime(1);
      expect(feedbackPane.get().isShown).toBe(false);
    }
  );

  it("keeps auto-close paused when the pointer leaves while keyboard focus remains inside", () => {
    feedbackPane.focus(fakeClip, clipSavedFeedback);
    const dialog = mountPane();
    const item = getControl("fake-link-item-1");

    dialog.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    moveFocus(null, item);
    dialog.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));

    vi.advanceTimersByTime(5000);
    expect(feedbackPane.get().isShown).toBe(true);

    moveFocus(item, outsideControl);
    vi.advanceTimersByTime(4000);
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it("keeps auto-close paused when focus moves out while the pointer stays over the pane", () => {
    feedbackPane.focus(fakeClip, clipSavedFeedback);
    const dialog = mountPane();
    const item = getControl("fake-link-item-1");

    dialog.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    moveFocus(null, dialog);
    moveFocus(dialog, item);
    moveFocus(item, outsideControl);

    vi.advanceTimersByTime(5000);
    expect(feedbackPane.get().isShown).toBe(true);

    dialog.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
    vi.advanceTimersByTime(4000);
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it("closes after the pointer leaves when a click, not the keyboard, moved focus inside", () => {
    feedbackPane.focus(fakeClip, clipSavedFeedback);
    const dialog = mountPane();
    const item = getControl("fake-link-item-1");
    const matches = item.matches.bind(item);
    vi.spyOn(item, "matches").mockImplementation(
      (selector) => selector !== ":focus-visible" && matches(selector)
    );

    dialog.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    moveFocus(null, item);
    vi.advanceTimersByTime(5000);
    expect(feedbackPane.get().isShown).toBe(true);

    dialog.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
    vi.advanceTimersByTime(4000);
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it("pauses auto-close on keyboard focus even on touch-capable devices", () => {
    mocks.isTouchDevice = true;
    feedbackPane.focus(fakeClip, clipSavedFeedback);
    const dialog = mountPane();
    const item = getControl("fake-link-item-1");

    dialog.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    moveFocus(null, item);

    vi.advanceTimersByTime(5000);
    expect(feedbackPane.get().isShown).toBe(true);

    moveFocus(item, outsideControl);
    vi.advanceTimersByTime(4000);
    expect(feedbackPane.get().isShown).toBe(false);
  });

  it.each([
    [
      "a failed page save",
      () => {
        feedbackPane.onPageSaveStart("Saving...");
        feedbackPane.onPageSaved("Fake save failed", AlertType.ERROR);
      }
    ],
    [
      "the link shortcut on an unsaved page",
      () =>
        feedbackPane.update((n) => {
          n.isShowStatusOnly = true;
          n.feedback = "Fake page is not saved";
          n.isShown = true;
          return n;
        })
    ]
  ])(
    "lets the keyboard reach and pause the status-only pane after %s",
    (_label, openPane) => {
      openPane();
      const dialog = mountPane();
      expect(dialog.tabIndex).toBe(0);
      expect(dialog.classList.contains("outline-none")).toBe(false);
      expect(dialog.querySelector("a, button, input, [tabindex]")).toBeNull();

      vi.advanceTimersByTime(2000);
      moveFocus(null, dialog);
      vi.advanceTimersByTime(6000);
      expect(feedbackPane.get().isShown).toBe(true);

      moveFocus(dialog, outsideControl);
      vi.advanceTimersByTime(3999);
      expect(feedbackPane.get().isShown).toBe(true);
      vi.advanceTimersByTime(1);
      expect(feedbackPane.get().isShown).toBe(false);
    }
  );

  it("keeps a focused status-only pane open when the save fails while it has focus", () => {
    feedbackPane.onPageSaveStart("Saving...");
    const dialog = mountPane();
    moveFocus(null, dialog);
    feedbackPane.onPageSaved("Fake save failed", AlertType.ERROR);
    flushSync();

    vi.advanceTimersByTime(6000);
    expect(feedbackPane.get().isShown).toBe(true);
  });

  it("leaves the pane with its own controls out of the tab order, also after a save completes", () => {
    feedbackPane.onPageSaveStart("Saving...");
    const dialog = mountPane();
    expect(dialog.tabIndex).toBe(0);

    feedbackPane.onPageSaved("Page saved!");
    flushSync();
    expect(getControl("fake-link-item-1")).toBeTruthy();
    expect(dialog.tabIndex).toBe(-1);
    expect(dialog.classList.contains("outline-none")).toBe(true);
  });
});
