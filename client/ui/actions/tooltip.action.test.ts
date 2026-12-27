import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tooltip } from "./popover.action";

vi.mock("@21n/ui/elements/markdown/markdown.utils", () => ({
  renderMdAsHtml: (value: string) => value
}));

vi.mock("@21n/shared-utils/browser-platform", () => ({
  detectTouchDevice: () => false
}));

describe("client/ui/actions/popover.action tooltip", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete (window as unknown as Record<string, unknown>).ontouchstart;
    Object.defineProperty(window, "innerWidth", {
      value: 1280,
      configurable: true
    });
    Object.defineProperty(window, "innerHeight", {
      value: 720,
      configurable: true
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("renders into the shadow root tooltips container and leaves host page tooltips untouched", () => {
    const hostTooltips = document.createElement("div");
    hostTooltips.id = "tooltips";
    hostTooltips.innerHTML = '<span data-host="keep">Host tooltip</span>';
    document.body.append(hostTooltips);

    const shadowHost = document.createElement("div");
    document.body.append(shadowHost);
    const shadowRoot = shadowHost.attachShadow({ mode: "open" });

    const shadowTooltips = document.createElement("div");
    shadowTooltips.id = "tooltips";
    shadowTooltips.innerHTML = '<span data-shadow="keep">Existing</span>';
    const trigger = document.createElement("button");
    shadowRoot.append(trigger, shadowTooltips);

    const action = tooltip(trigger, { text: "Bookmark current timestamp" });

    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    const created = shadowTooltips.querySelector(".tooltip");
    expect(created?.textContent).toBe("Bookmark current timestamp");
    expect(hostTooltips.innerHTML).toBe(
      '<span data-host="keep">Host tooltip</span>'
    );

    trigger.dispatchEvent(new MouseEvent("mouseleave"));
    expect(shadowTooltips.querySelector(".tooltip")).toBeNull();
    expect(shadowTooltips.innerHTML).toBe(
      '<span data-shadow="keep">Existing</span>'
    );
    expect(hostTooltips.innerHTML).toBe(
      '<span data-host="keep">Host tooltip</span>'
    );

    action.destroy();
  });

  it("falls back to the trigger inside a shadow root without touching host page #tooltips", () => {
    const hostTooltips = document.createElement("div");
    hostTooltips.id = "tooltips";
    hostTooltips.innerHTML = '<span data-host="keep">Host tooltip</span>';
    document.body.append(hostTooltips);

    const shadowHost = document.createElement("div");
    document.body.append(shadowHost);
    const shadowRoot = shadowHost.attachShadow({ mode: "open" });

    const trigger = document.createElement("button");
    shadowRoot.append(trigger);

    const action = tooltip(trigger, { text: "Click to seek" });

    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    expect(trigger.querySelector(".tooltip")?.textContent).toBe("Click to seek");
    expect(hostTooltips.innerHTML).toBe(
      '<span data-host="keep">Host tooltip</span>'
    );

    trigger.dispatchEvent(new MouseEvent("mouseleave"));
    expect(trigger.querySelector(".tooltip")).toBeNull();
    expect(hostTooltips.innerHTML).toBe(
      '<span data-host="keep">Host tooltip</span>'
    );

    action.destroy();
  });

  it("resolves the shadow root container lazily when the trigger connects after action setup", () => {
    const hostTooltips = document.createElement("div");
    hostTooltips.id = "tooltips";
    hostTooltips.innerHTML = "<span>Host content</span>";
    document.body.append(hostTooltips);

    const trigger = document.createElement("button");
    const action = tooltip(trigger, { text: "Open side panel" });

    const shadowHost = document.createElement("div");
    document.body.append(shadowHost);
    const shadowRoot = shadowHost.attachShadow({ mode: "open" });
    const shadowTooltips = document.createElement("div");
    shadowTooltips.id = "tooltips";
    shadowRoot.append(trigger, shadowTooltips);

    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    expect(shadowTooltips.querySelector(".tooltip")?.textContent).toBe(
      "Open side panel"
    );
    expect(hostTooltips.innerHTML).toBe("<span>Host content</span>");

    action.destroy();
    expect(shadowTooltips.querySelector(".tooltip")).toBeNull();
    expect(hostTooltips.innerHTML).toBe("<span>Host content</span>");
  });

  it("removes only the tooltip it created when document #tooltips holds other content", () => {
    const docTooltips = document.createElement("div");
    docTooltips.id = "tooltips";
    docTooltips.innerHTML = '<span data-other="keep">Other content</span>';
    const firstTrigger = document.createElement("button");
    const secondTrigger = document.createElement("button");
    document.body.append(firstTrigger, secondTrigger, docTooltips);

    const first = tooltip(firstTrigger, { text: "First tooltip" });
    const second = tooltip(secondTrigger, { text: "Second tooltip" });

    firstTrigger.dispatchEvent(new MouseEvent("mouseenter"));
    secondTrigger.dispatchEvent(new MouseEvent("mouseenter"));
    expect(docTooltips.querySelectorAll(".tooltip")).toHaveLength(2);

    firstTrigger.dispatchEvent(new MouseEvent("mouseleave"));
    expect(docTooltips.querySelectorAll(".tooltip")).toHaveLength(1);
    expect(docTooltips.querySelector(".tooltip")?.textContent).toBe(
      "Second tooltip"
    );
    expect(docTooltips.querySelector('[data-other="keep"]')).not.toBeNull();

    second.update({ text: "Second tooltip", disabled: true });
    expect(docTooltips.querySelector(".tooltip")).toBeNull();
    expect(docTooltips.querySelector('[data-other="keep"]')).not.toBeNull();

    first.destroy();
    second.destroy();
  });

  it("cancels a pending show timer when mouseleave happens before the delay elapses", async () => {
    vi.useFakeTimers();
    const docTooltips = document.createElement("div");
    docTooltips.id = "tooltips";
    const trigger = document.createElement("button");
    document.body.append(trigger, docTooltips);

    const action = tooltip(trigger, { text: "Delayed", delay: 300 });

    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    vi.advanceTimersByTime(200);
    trigger.dispatchEvent(new MouseEvent("mouseleave"));
    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    vi.advanceTimersByTime(150);
    expect(
      (docTooltips.querySelector(".tooltip") as HTMLElement | null)?.style
        .opacity
    ).toBe("");

    vi.advanceTimersByTime(150);
    expect(
      (docTooltips.querySelector(".tooltip") as HTMLElement | null)?.style
        .opacity
    ).toBe("1");

    action.destroy();
  });

  it("shows on a touch device for a mouse, not for a tap", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("ontouchstart", null);
    const docTooltips = document.createElement("div");
    docTooltips.id = "tooltips";
    const trigger = document.createElement("button");
    document.body.append(trigger, docTooltips);
    const point = (type: string, pointerType: string) =>
      trigger.dispatchEvent(Object.assign(new Event(type), { pointerType }));

    const action = tooltip(trigger, {
      text: "Example space",
      isPerPointer: true
    });

    try {
      point("pointerenter", "touch");
      trigger.dispatchEvent(new MouseEvent("mouseenter"));
      expect(docTooltips.querySelector(".tooltip")).toBeNull();

      point("pointerenter", "mouse");
      trigger.dispatchEvent(new MouseEvent("mouseenter"));
      expect(docTooltips.querySelector(".tooltip")?.textContent).toBe(
        "Example space"
      );
      await tick();
      vi.advanceTimersByTime(300);
      const shown = () =>
        docTooltips.querySelector<HTMLElement>(".tooltip")?.style.opacity;
      expect(shown()).toBe("1");
      point("pointerenter", "touch");
      point("pointerleave", "touch");
      expect(shown()).toBe("1");

      point("pointerleave", "mouse");
      trigger.dispatchEvent(new MouseEvent("mouseleave"));
      expect(docTooltips.querySelector(".tooltip")).toBeNull();

      point("pointerenter", "mouse");
      trigger.dispatchEvent(new MouseEvent("mouseenter"));
      action.destroy();
      expect(docTooltips.querySelector(".tooltip")).toBeNull();
    } finally {
      action.destroy();
      vi.unstubAllGlobals();
    }
  });

  it.each([100, 300])(
    "dismisses an activation tooltip after %i ms of mouse hover",
    async (hoverTime) => {
      vi.useFakeTimers();
      const trigger = document.createElement("button");
      document.body.append(trigger);
      const action = tooltip(trigger, {
        text: "Example space",
        isDismissOnClick: true
      });

      trigger.dispatchEvent(new MouseEvent("mouseenter"));
      await tick();
      vi.advanceTimersByTime(hoverTime);
      expect(trigger.querySelector(".tooltip")).not.toBeNull();
      if (hoverTime === 300) {
        expect(trigger.querySelector<HTMLElement>(".tooltip")?.style.opacity).toBe(
          "1"
        );
      }

      trigger.click();
      vi.advanceTimersByTime(300);
      expect(trigger.querySelector(".tooltip")).toBeNull();
      action.destroy();
    }
  );
});
