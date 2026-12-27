/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resizable } from "./resize.action";

const START_WIDTH = 200;
const START_HEIGHT = 100;

type ResizableOptions = NonNullable<Parameters<typeof resizable>[1]>;
type ResizeEdge = NonNullable<ResizableOptions["edges"]>[number];

/** Mounts a panel at (0, 0) whose layout sizes follow its inline styles. */
function mountPanel(options: ResizableOptions) {
  const panel = document.createElement("div");
  panel.style.width = `${START_WIDTH}px`;
  panel.style.height = `${START_HEIGHT}px`;
  Object.defineProperty(panel, "offsetWidth", {
    get: () => parseFloat(panel.style.width)
  });
  Object.defineProperty(panel, "offsetHeight", {
    get: () => parseFloat(panel.style.height)
  });
  document.body.append(panel);
  const action = resizable(panel, options);
  return { panel, destroy: () => action?.destroy?.() };
}

function getGrip(panel: HTMLElement, edge: ResizeEdge) {
  const handle = panel.querySelector<HTMLElement>(
    `.resizer[data-edge="${edge}"]`
  )!;
  const pill = handle.querySelector<HTMLElement>("[data-follow]")!;
  const hitArea = panel.querySelector<HTMLElement>(
    `[data-edge="${edge}"]:not(.resizer)`
  )!;
  return { handle, pill, hitArea };
}

/** Reports the panel's current size as the grip's bounds and records each read. */
function trackBoundsReads(panel: HTMLElement, handle: HTMLElement) {
  const sizesAtRead: { width: string; height: string }[] = [];
  vi.spyOn(handle, "getBoundingClientRect").mockImplementation(() => {
    const { width, height } = panel.style;
    sizesAtRead.push({ width, height });
    return new DOMRect(0, 0, parseFloat(width), parseFloat(height));
  });
  return sizesAtRead;
}

function sendMouse(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number
) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY })
  );
}

describe("client/ui/actions/resize.action", () => {
  let destroy: () => void = () => {};

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it.each([
    {
      edge: "right" as const,
      start: [200, 50],
      moves: [
        [230, 50],
        [260, 50]
      ],
      sizesAtRead: [
        { width: "200px", height: "100px" },
        { width: "230px", height: "100px" }
      ],
      finalSize: { width: "260px", height: "100px" }
    },
    {
      edge: "bottom" as const,
      start: [100, 100],
      moves: [
        [100, 130],
        [100, 160]
      ],
      sizesAtRead: [
        { width: "200px", height: "100px" },
        { width: "200px", height: "130px" }
      ],
      finalSize: { width: "200px", height: "160px" }
    }
  ])(
    "reads the grip's bounds once per move, before the new size, on the $edge edge",
    ({ edge, start, moves, sizesAtRead, finalSize }) => {
      const mounted = mountPanel({ edges: [edge] });
      destroy = mounted.destroy;
      const { panel } = mounted;
      const { handle } = getGrip(panel, edge);
      const reads = trackBoundsReads(panel, handle);

      sendMouse(handle, "mousedown", start[0], start[1]);
      expect(reads).toEqual([]);

      moves.forEach(([x, y], index) => {
        sendMouse(document, "mousemove", x, y);
        expect(reads).toEqual(sizesAtRead.slice(0, index + 1));
      });

      expect(panel.style.width).toBe(finalSize.width);
      expect(panel.style.height).toBe(finalSize.height);
    }
  );

  it("keeps the size in its limits, reports it and places the grip on a right edge drag", () => {
    const onResize = vi.fn();
    const mounted = mountPanel({
      edges: ["right"],
      onResize,
      minWidth: 80,
      maxWidth: 300
    });
    destroy = mounted.destroy;
    const { panel } = mounted;
    const { handle, pill } = getGrip(panel, "right");
    trackBoundsReads(panel, handle);
    sendMouse(handle, "mousedown", 200, 50);

    sendMouse(document, "mousemove", 250, 60);
    expect(panel.style.width).toBe("250px");
    expect(pill.style.top).toBe("60px");
    expect(onResize).toHaveBeenLastCalledWith({
      width: 250,
      height: 100,
      landscapiness: 2.5,
      isPortrait: false
    });

    sendMouse(document, "mousemove", 900, 500);
    expect(panel.style.width).toBe("300px");
    expect(pill.style.top).toBe("76px");
    expect(onResize).toHaveBeenLastCalledWith({
      width: 300,
      height: 100,
      landscapiness: 3,
      isPortrait: false
    });

    sendMouse(document, "mousemove", 0, -40);
    expect(panel.style.width).toBe("80px");
    expect(pill.style.top).toBe("24px");
    expect(onResize).toHaveBeenLastCalledWith({
      width: 80,
      height: 100,
      landscapiness: 0.8,
      isPortrait: true
    });

    expect(onResize).toHaveBeenCalledTimes(3);
    sendMouse(document, "mouseup", 0, -40);
    sendMouse(document, "mousemove", 250, 60);
    expect(panel.style.width).toBe("80px");
    expect(onResize).toHaveBeenCalledTimes(3);
  });

  it("keeps the size in its limits, reports it and places the grip on a bottom edge drag", () => {
    const onResize = vi.fn();
    const mounted = mountPanel({
      edges: ["bottom"],
      onResize,
      minHeight: 50,
      maxHeight: 160
    });
    destroy = mounted.destroy;
    const { panel } = mounted;
    const { handle, pill } = getGrip(panel, "bottom");
    trackBoundsReads(panel, handle);
    sendMouse(handle, "mousedown", 100, 100);

    sendMouse(document, "mousemove", 120, 125);
    expect(panel.style.height).toBe("125px");
    expect(pill.style.left).toBe("120px");
    expect(onResize).toHaveBeenLastCalledWith({
      width: 200,
      height: 125,
      landscapiness: 1.6,
      isPortrait: false
    });

    sendMouse(document, "mousemove", 400, 900);
    expect(panel.style.height).toBe("160px");
    expect(pill.style.left).toBe("176px");

    sendMouse(document, "mousemove", -40, 0);
    expect(panel.style.height).toBe("50px");
    expect(pill.style.left).toBe("24px");
    expect(onResize).toHaveBeenLastCalledWith({
      width: 200,
      height: 50,
      landscapiness: 4,
      isPortrait: false
    });
  });

  it("moves the grip to the pointer on hover without a drag", () => {
    const onResize = vi.fn();
    const mounted = mountPanel({ edges: ["right", "bottom"], onResize });
    destroy = mounted.destroy;
    const { panel } = mounted;
    const right = getGrip(panel, "right");
    const bottom = getGrip(panel, "bottom");
    const rightReads = trackBoundsReads(panel, right.handle);
    trackBoundsReads(panel, bottom.handle);

    sendMouse(right.hitArea, "mousemove", 200, 40);
    expect(right.pill.style.top).toBe("40px");
    sendMouse(right.handle, "mousemove", 200, 70);
    expect(right.pill.style.top).toBe("70px");
    expect(rightReads).toHaveLength(2);

    sendMouse(bottom.hitArea, "mousemove", 150, 100);
    expect(bottom.pill.style.left).toBe("150px");

    expect(panel.style.width).toBe("200px");
    expect(panel.style.height).toBe("100px");
    expect(onResize).not.toHaveBeenCalled();
  });
});
