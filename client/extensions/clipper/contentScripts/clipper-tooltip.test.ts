import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

vi.mock("@21n/shared-utils/browser-platform", () => ({
  detectTouchDevice: () => false
}));
vi.mock("@21n/ui/elements/markdown/markdown.utils", () => ({
  renderMdAsHtml: (value: string) => value
}));
vi.mock("@nucleum/extensions/clipper/contentScripts/webpage.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    webpage: {
      ...writable({ id: "node:page", clips: [] }),
      openInModal: vi.fn(),
      saveVideoBookmark: () => [Promise.resolve(null), Promise.resolve(null)]
    }
  };
});
vi.mock("@nucleum/client/runtime/extensions/messaging", () => ({
  relayToBackgroundScript: vi.fn()
}));
vi.mock("@nucleum/extensions/navigation", () => ({
  resolveAppPath: (path: string) => `https://app.example.test/${path}`
}));
vi.mock("@nucleum/extensions/clipper/parsers/shared/video.utils", () => ({
  seekToTimestamp: vi.fn(),
  getVideoPlayData: () => ({
    currentTime: 0,
    isAdPlaying: false,
    isVideoPaused: true
  }),
  checkIfVideoPaused: () => true,
  pauseVideo: vi.fn()
}));
vi.mock(
  "@21n/ui/compositions/files/FileView.svelte",
  () => import("../../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@21n/ui/elements/Icon.svelte",
  () => import("../../../../tests/fixtures/components/EmptyStub.svelte")
);

import VideoContentScript from "./VideoContentScript.svelte";
import VideoTimelineClipItem from "./parts/VideoTimelineClipItem.svelte";

let mounted: Record<string, unknown>[] = [];

beforeEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as Record<string, unknown>).ontouchstart;
});

afterEach(async () => {
  for (const instance of mounted) {
    await unmount(instance);
  }
  mounted = [];
  document.body.innerHTML = "";
});

describe("video clipper tooltips inside a shadow root", () => {
  it("uses the extension shadow root #tooltips and keeps host page #tooltips intact", () => {
    const hostTooltips = document.createElement("div");
    hostTooltips.id = "tooltips";
    hostTooltips.innerHTML = '<span data-host="keep">Host tooltip</span>';
    document.body.append(hostTooltips);

    const shadowHost = document.createElement("div");
    document.body.append(shadowHost);
    const shadowRoot = shadowHost.attachShadow({ mode: "open" });

    const container = document.createElement("div");
    const shadowTooltips = document.createElement("div");
    shadowTooltips.id = "tooltips";
    shadowRoot.append(container, shadowTooltips);

    mounted.push(
      mount(VideoContentScript, {
        target: container,
        props: { contentType: NodeType.YOUTUBE_BOOKMARK }
      }),
      mount(VideoTimelineClipItem, {
        target: container,
        props: {
          clip: {
            id: "node:fake",
            label: "Fake bookmark",
            contentType: NodeType.YOUTUBE_BOOKMARK,
            body: { timestamp: 72 },
            links: []
          } as any,
          index: 0,
          currentVideoTime: 0,
          seek: vi.fn()
        }
      })
    );
    flushSync();

    const triggers = [
      shadowRoot.querySelector('button[aria-label="Bookmark current timestamp"]'),
      shadowRoot.querySelector('button[aria-label="Open side panel"]'),
      shadowRoot.querySelector('a[aria-label="Open in app"]'),
      shadowRoot.querySelector('button[aria-label="01:12 Fake bookmark"]')
    ];

    for (const trigger of triggers) {
      expect(trigger).not.toBeNull();
      trigger!.dispatchEvent(new MouseEvent("mouseenter"));
      expect(shadowTooltips.querySelector(".tooltip")).not.toBeNull();
      expect(hostTooltips.innerHTML).toBe(
        '<span data-host="keep">Host tooltip</span>'
      );

      trigger!.dispatchEvent(new MouseEvent("mouseleave"));
      expect(shadowTooltips.querySelector(".tooltip")).toBeNull();
      expect(hostTooltips.innerHTML).toBe(
        '<span data-host="keep">Host tooltip</span>'
      );
    }
  });
});
