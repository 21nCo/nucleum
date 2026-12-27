import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

const openInModal = vi.hoisted(() => vi.fn());
vi.mock("@nucleum/extensions/clipper/contentScripts/webpage.store", () => ({
  webpage: { openInModal }
}));
vi.mock("@21n/ui/actions/popover.action", () => ({ tooltip: () => ({}) }));
vi.mock(
  "@21n/ui/compositions/files/FileView.svelte",
  () => import("../../../../tests/fixtures/components/EmptyStub.svelte")
);

import { createClipButton } from "@nucleum/extensions/clipper/clipper.utils";
import { viewportOverlayClass } from "@21n/ui/elements/modal/overlay-classes";
import MultimediaClipper from "./MultimediaClipper.svelte";
import VideoTimelineClipItem from "./parts/VideoTimelineClipItem.svelte";

let mounted: Record<string, unknown> | undefined;

beforeEach(() => {
  openInModal.mockReset();
  document.body.innerHTML = "";
});

afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent?.trim()) ===
      name
  );
}

function click(name: string) {
  const target = button(name);
  if (!target) throw new Error(`No button named ${name}`);
  target.click();
  flushSync();
}

describe("video timeline item", () => {
  function renderItem() {
    const seek = vi.fn();
    mounted = mount(VideoTimelineClipItem, {
      target: document.body,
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
        seek
      }
    });
    flushSync();
    return seek;
  }

  it("seeks from a button named by the time and title", () => {
    const seek = renderItem();
    click("01:12 Fake bookmark");
    expect(seek).toHaveBeenCalledExactlyOnceWith(72);
    expect(openInModal).not.toHaveBeenCalled();
  });

  it("opens the editor without seeking, from a button outside the seek button", () => {
    const seek = renderItem();
    expect(button("Edit")?.parentElement?.closest("button")).toBeNull();
    click("Edit");
    expect(openInModal).toHaveBeenCalledExactlyOnceWith(
      "node:fake",
      expect.anything()
    );
    expect(seek).not.toHaveBeenCalled();
  });
});

describe("clip buttons placed on a host page", () => {
  it("shows one button over a hovered image and removes it on click", () => {
    const image = document.createElement("img");
    document.body.append(image);
    mounted = mount(MultimediaClipper, { target: document.body });
    flushSync();

    image.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    image.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    flushSync();
    expect(document.querySelectorAll("button")).toHaveLength(1);
    click("Clip");
    expect(button("Clip")).toBeUndefined();
  });

  it("places the button in the shared overlay, which lets the page through", () => {
    const image = document.createElement("img");
    image.getBoundingClientRect = () => ({ top: 40, left: 25 }) as DOMRect;
    document.body.append(image);
    mounted = mount(MultimediaClipper, { target: document.body });
    flushSync();

    image.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    flushSync();
    const clipButton = button("Clip")!;
    const overlay = clipButton.parentElement!;
    expect(overlay.className).toContain(viewportOverlayClass);
    expect(overlay.classList).toContain("pointer-events-none");
    expect(clipButton.classList).toContain("pointer-events-auto");
    expect(clipButton.style.top).toBe("40px");
    expect(clipButton.style.left).toBe("25px");

    image.dispatchEvent(new MouseEvent("mouseleave"));
    flushSync();
    expect(overlay.isConnected).toBe(false);
  });

  it("returns a detached button holding the clip icon", () => {
    const clipButton = createClipButton(document.createElement("div"));
    expect(clipButton.isConnected).toBe(false);
    expect(clipButton.tagName).toBe("BUTTON");
    expect(clipButton.className).toBe("ytclip");
    expect(clipButton.querySelector("svg path")).not.toBeNull();
    expect(clipButton.style.display).toBe("flex");
  });
});
