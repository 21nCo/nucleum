import { flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

const stubs = vi.hoisted(() => ({
  empty: () => import("../../../../tests/fixtures/components/EmptyStub.svelte"),
  link: () => ({
    default: (anchor: Node) => {
      const link = document.createElement("a");
      link.href = "#fake-link";
      anchor.parentNode?.insertBefore(link, anchor);
      return {};
    }
  })
}));

vi.mock("@nucleum/extensions/extension.store", () => ({
  DatafnExtensionMethod: {},
  extensionDatafn: vi.fn(async () => undefined)
}));
vi.mock("@plasmohq/messaging", () => ({ sendToBackground: vi.fn() }));
vi.mock("@nucleum/composition/SubAtomLogo.svelte", stubs.empty);
vi.mock("@nucleum/extensions/clipper/LinkBoxOnClipper.svelte", stubs.empty);
vi.mock("@nucleum/features/memory/common/linkbox/LinkItems.svelte", stubs.link);
vi.mock(
  "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte",
  stubs.empty
);
vi.mock("@21n/ui/compositions/files/FileView.svelte", stubs.empty);
vi.mock(
  "@nucleum/features/memory/node/thumbnail/NodeThumbnailTweetPreview.svelte",
  stubs.empty
);
vi.mock(
  "@nucleum/features/memory/node/thumbnail/NodeThumbnailSocialPostPreview.svelte",
  stubs.empty
);

import FeedbackPane from "@nucleum/extensions/clipper/feedbackPane/feedbackPane.svelte";
import LoginNotification from "@nucleum/extensions/clipper/feedbackPane/LoginNotification.svelte";
import SyncPane from "@nucleum/extensions/clipper/syncPane/SyncPane.svelte";
import { feedbackPane } from "@nucleum/extensions/clipper/contentScripts/feedback-pane.store";
import { syncStore } from "@nucleum/extensions/clipper/contentScripts/sync.store";
import { webpage } from "@nucleum/extensions/clipper/contentScripts/webpage.store";
import { SyncStatus } from "@nucleum/extensions/clipper/contentScripts/types";

let mounted: Record<string, unknown> | undefined;

function openPane(component: Component<any>, props: Record<string, unknown> = {}) {
  mounted = mount(component, { target: document.body, props });
  flushSync();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Pane did not render");
  return dialog;
}

function describedText(dialog: HTMLElement) {
  const id = dialog.getAttribute("aria-describedby");
  return id === null
    ? null
    : document.getElementById(id)?.textContent?.replace(/\s+/g, " ").trim();
}

function expectTabStop(dialog: HTMLElement, message: string) {
  expect(dialog.tabIndex).toBe(0);
  expect(dialog.classList.contains("outline-none")).toBe(false);
  expect(dialog.getAttribute("aria-label")).toBe("Memotron clipper");
  expect(describedText(dialog)).toContain(message);
  expect(dialog.querySelector("a, input, button:not(:disabled)")).toBeNull();
}

function expectNoTabStop(dialog: HTMLElement) {
  expect(dialog.tabIndex).toBe(-1);
  expect(dialog.classList.contains("outline-none")).toBe(true);
  expect(dialog.getAttribute("aria-label")).toBe("Memotron clipper");
  expect(describedText(dialog)).toBeNull();
  expect(dialog.querySelector("a, button:not(:disabled)")).not.toBeNull();
}

function setSyncStatus(status: SyncStatus, message?: string) {
  syncStore.update((n) => ({ ...n, status, message }));
  flushSync();
}

describe("clipper panes without a control to focus", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    Element.prototype.animate ??= () =>
      ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
    webpage.set({ url: "https://example.test/", title: "Fake page", clips: [] });
    feedbackPane.reset();
    setSyncStatus(SyncStatus.NOT_SYNCED);
  });

  afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("exposes the message of a failed save", () => {
    feedbackPane.onPageSaveStart("Fake saving...");
    const dialog = openPane(FeedbackPane);
    expectTabStop(dialog, "Fake saving...");

    feedbackPane.onPageSaved("Fake save failed", AlertType.ERROR);
    flushSync();
    expectTabStop(dialog, "Fake save failed");
  });

  it("exposes the message of the link shortcut on an unsaved page", () => {
    feedbackPane.setErrorFeedback({
      message: "Fake page is not saved",
      isPreventAutoClose: false
    });
    feedbackPane.update((n) => ({ ...n, isShowStatusOnly: true }));
    feedbackPane.toggle();
    expectTabStop(openPane(FeedbackPane), "Fake page is not saved");
  });

  it("leaves a completed save, which has controls, out of the tab order", () => {
    feedbackPane.onPageSaved("Fake page saved");
    expectNoTabStop(openPane(FeedbackPane));
  });

  it("exposes the login success message", () => {
    expectTabStop(
      openPane(LoginNotification, { code: 1 }),
      "Login successful. Please close this page."
    );
  });

  it.each([-3, -2, 0])(
    "leaves the login pane with buttons out of the tab order for code %i",
    (code) => {
      expectNoTabStop(openPane(LoginNotification, { code }));
    }
  );

  it("exposes the sync progress only while its button is disabled", () => {
    const dialog = openPane(SyncPane);
    expectNoTabStop(dialog);
    setSyncStatus(SyncStatus.SYNCING, "Fake sync running");
    expectTabStop(dialog, "Fake sync running");
    setSyncStatus(SyncStatus.SYNCED);
    expectNoTabStop(dialog);
  });

  it.each([SyncStatus.SYNCED, SyncStatus.ERRORED])(
    "keeps focus on a tab stop from the sync button through a sync that ends as %s",
    (endStatus) => {
      const dialog = openPane(SyncPane);
      const button = dialog.querySelector("button");
      button?.focus();
      expect(document.activeElement).toBe(button);

      setSyncStatus(SyncStatus.SYNCING, "Fake sync running");
      expect(document.activeElement).toBe(dialog);
      expectTabStop(dialog, "Fake sync running");

      setSyncStatus(endStatus, "Fake sync result");
      expect(document.activeElement).toBe(dialog);
      expect(dialog.tabIndex).toBe(0);
      expect(describedText(dialog)).toContain("Fake sync result");

      button?.focus();
      flushSync();
      expectNoTabStop(dialog);
    }
  );

  it("does not take focus from the page when a sync starts", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    openPane(SyncPane);
    outside.focus();
    setSyncStatus(SyncStatus.SYNCING, "Fake sync running");
    expect(document.activeElement).toBe(outside);
  });
});
