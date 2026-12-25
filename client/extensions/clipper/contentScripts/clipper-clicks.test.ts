import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

const mocks = vi.hoisted(() => ({
  closeModalClip: vi.fn(),
  relay: vi.fn(),
  stub: () => import("../../../../tests/fixtures/components/EmptyStub.svelte")
}));
vi.mock("@nucleum/extensions/clipper/contentScripts/feedback-pane.store", () => ({
  feedbackPane: { closeModalClip: mocks.closeModalClip }
}));
vi.mock("@nucleum/extensions/clipper/contentScripts/webpage.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    webpage: {
      ...writable({ clips: [] }),
      saveVideoBookmark: () => [Promise.resolve(null), Promise.resolve(null)]
    }
  };
});
vi.mock("@nucleum/client/runtime/extensions/messaging", () => ({
  relayToBackgroundScript: mocks.relay
}));
vi.mock("@plasmohq/messaging/port", () => ({
  getPort: () => ({
    onMessage: { addListener() {}, removeListener() {} },
    postMessage() {},
    disconnect() {}
  })
}));
vi.mock(
  "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte",
  mocks.stub
);
vi.mock("@nucleum/extensions/clipper/LinkBoxOnClipper.svelte", mocks.stub);
vi.mock("@nucleum/features/memory/common/linkbox/LinkItems.svelte", mocks.stub);
vi.mock("@nucleum/features/memory/node/title/NodeTitle.svelte", mocks.stub);
vi.mock("@21n/ui/elements/button/Button.svelte", mocks.stub);
vi.mock("@21n/ui/elements/Icon.svelte", mocks.stub);

import ClipModal from "@nucleum/extensions/clipper/ClipModal.svelte";
import YoutubeContentScript from "./YoutubeContentScript.svelte";
import YoutubePlayerOverlayScript from "./YoutubePlayerOverlayScript.svelte";

let host: HTMLElement;
let mounted: Record<string, unknown> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  const event = { addListener() {}, removeListener() {} };
  vi.stubGlobal("chrome", {
    runtime: { onMessage: event },
    storage: { onChanged: event }
  });
  Element.prototype.animate ??= () =>
    ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  host = document.createElement("div");
  document.body.replaceChildren(host);
});

afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
  vi.unstubAllGlobals();
});

/** Clicks the way a pointer does; a keyboard click has a detail of 0. */
function pointerClick(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
}

describe("clip window backdrop", () => {
  it("closes on a backdrop click and stays open for clicks inside the dialog", () => {
    mounted = mount(ClipModal, {
      target: host,
      props: {
        clip: {
          id: "node:fake",
          label: "Fake bookmark",
          contentType: NodeType.WEB_SCREENSHOT
        } as any,
        onAction: async () => ({})
      }
    });
    flushSync();
    const dialog = document.querySelector("[role=dialog]")!;
    const backdrop = document.querySelector(".pop-overlay")!;
    expect(dialog.parentElement).toBe(backdrop);

    pointerClick(dialog);
    pointerClick(dialog.firstElementChild!);
    expect(mocks.closeModalClip).not.toHaveBeenCalled();
    pointerClick(backdrop);
    expect(mocks.closeModalClip).toHaveBeenCalledOnce();
  });
});

describe.each([
  ["YouTube bar", YoutubeContentScript],
  ["YouTube player overlay", YoutubePlayerOverlayScript]
])("%s", (_, component) => {
  it("keeps an add click from the page and from the side panel button", () => {
    const onPageClick = vi.fn();
    document.body.addEventListener("click", onPageClick, { once: true });
    mounted = mount(component, { target: host });
    flushSync();
    const [sidePanel, add] = document.querySelectorAll("button");
    mocks.relay.mockClear();

    pointerClick(add);
    expect(onPageClick).not.toHaveBeenCalled();
    expect(mocks.relay).not.toHaveBeenCalled();
    pointerClick(sidePanel);
    expect(mocks.relay).toHaveBeenCalledOnce();
    expect(onPageClick).toHaveBeenCalledOnce();
  });
});
