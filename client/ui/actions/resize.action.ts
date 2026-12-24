import type { Action } from "svelte/action";

type Edge = "left" | "right" | "top" | "bottom";
type ContainerDimensions = {
  width: number;
  height: number;
  landscapiness: number;
  isPortrait: boolean;
};

interface ResizableOptions {
  edges?: Edge[];
  onResize?: (dimensions: {
    width: number;
    height: number;
    landscapiness: number;
    isPortrait: boolean;
  }) => void;
  enabled?: boolean;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
}

export const resizable: Action<HTMLElement, ResizableOptions> = (
  node,
  options = {}
) => {
  let {
    edges = ["left", "right", "top", "bottom"],
    onResize,
    enabled = true,
    minWidth = 0,
    maxWidth = Infinity,
    minHeight = 0,
    maxHeight = Infinity
  } = options;

  let resizing = false;
  let activeEdge: Edge | null = null;
  let startX: number;
  let startY: number;
  let startWidth: number;
  let startHeight: number;
  let handles: HTMLDivElement[] = [];
  let hitAreas: HTMLDivElement[] = [];
  let overlay: HTMLDivElement | null = null;
  let hoverTimeouts: Map<Edge, number> = new Map();
  let isAnyHandleVisible = false;

  function createHitArea(edge: Edge) {
    const hitArea = document.createElement("div");
    hitArea.style.position = "absolute";
    hitArea.style.zIndex = "20";
    hitArea.style.backgroundColor = "rgba(0, 0, 0, 0)";
    hitArea.dataset.edge = edge;

    // Set position and size
    switch (edge) {
      case "left":
        hitArea.style.top = "0";
        hitArea.style.left = "-5px";
        hitArea.style.width = "10px";
        hitArea.style.height = "100%";
        hitArea.style.cursor = "col-resize";
        break;
      case "right":
        hitArea.style.top = "0";
        hitArea.style.right = "-5px";
        hitArea.style.width = "10px";
        hitArea.style.height = "100%";
        hitArea.style.cursor = "col-resize";
        break;
      case "top":
        hitArea.style.top = "-5px";
        hitArea.style.left = "0";
        hitArea.style.width = "100%";
        hitArea.style.height = "10px";
        hitArea.style.cursor = "row-resize";
        break;
      case "bottom":
        hitArea.style.bottom = "-5px";
        hitArea.style.left = "0";
        hitArea.style.width = "100%";
        hitArea.style.height = "10px";
        hitArea.style.cursor = "row-resize";
        break;
    }

    node.appendChild(hitArea);

    hitArea.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      enabled && startResize(e, edge);
    });

    const handle = handles.find((h) => h.dataset.edge === edge);
    if (handle) {
      const showHandle = () => {
        if (enabled && !resizing) {
          clearTimeout(hoverTimeouts.get(edge));
          handle.style.display = "block";
          isAnyHandleVisible = true;
        }
      };

      const hideHandle = () => {
        if (enabled && !resizing) {
          const timeoutId = window.setTimeout(() => {
            const isStillHovering =
              hitArea.matches(":hover") || handle.matches(":hover");
            if (!isStillHovering) {
              hitArea.style.backgroundColor = "rgba(0, 0, 0, 0)";
              handle.style.display = "none";
              checkIfAllHandlesHidden();
            }
          }, 100);
          hoverTimeouts.set(edge, timeoutId);
        }
      };

      hitArea.addEventListener("mouseenter", showHandle);
      hitArea.addEventListener("mousemove", (event) =>
        followPointer(handle, event)
      );
      hitArea.addEventListener("mouseleave", hideHandle);

      handle.addEventListener("mouseenter", () => {
        clearTimeout(hoverTimeouts.get(edge));
      });
      handle.addEventListener("mouseleave", hideHandle);
    } else {
      console.warn(`No handle found for edge: ${edge}`);
    }

    return hitArea;
  }

  function createHandle(edge: Edge) {
    const handle = document.createElement("div");
    handle.className = `absolute ${getHandleClass(edge)}`;
    handle.style[edge] = "-6px";
    handle.append(...createGripParts(edge));
    handle.addEventListener("mousemove", (event) =>
      followPointer(handle, event)
    );
    handle.style.display = "none";
    handle.dataset.edge = edge;
    handle.style.zIndex = "30";

    // Set the appropriate cursor for the handle
    switch (edge) {
      case "left":
      case "right":
        handle.style.cursor = "col-resize";
        break;
      case "top":
      case "bottom":
        handle.style.cursor = "row-resize";
        break;
    }

    node.appendChild(handle);

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      enabled && startResize(e, edge);
    });

    handle.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    handle.addEventListener("dragstart", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    handle.draggable = false;

    return handle;
  }

  function createPart(part: "line" | "pill", className: string) {
    const element = document.createElement("div");
    element.dataset.gripPart = part;
    element.className = className;
    return element;
  }

  /**
   * The handle's marks: a thin line on the edge and a grip pill that
   * follows the pointer along it.
   */
  function createGripParts(edge: Edge): HTMLDivElement[] {
    const isVertical = edge === "left" || edge === "right";
    const line = createPart(
      "line",
      isVertical
        ? "absolute inset-y-0 left-1/2 w-0 border-l border-brs4"
        : "absolute inset-x-0 top-1/2 h-0 border-t border-brs4"
    );
    const pill = createPart(
      "pill",
      `absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 ${isVertical ? "w-1 h-9" : "h-1 w-9"} rounded-full bg-fgs3`
    );
    pill.dataset.follow = "";
    if (isVertical) pill.style.maxHeight = "100%";
    else pill.style.maxWidth = "100%";
    return [line, pill];
  }

  /**
   * Moves a following grip pill to the pointer along the edge. A caller that
   * changes the node's size passes bounds it read before that change, so the
   * browser does not have to lay out the page again.
   */
  function followPointer(
    handle: HTMLDivElement,
    event: MouseEvent,
    bounds: DOMRect = handle.getBoundingClientRect()
  ) {
    const pill = handle.querySelector<HTMLElement>("[data-follow]");
    if (!pill) return;
    const isVertical =
      handle.dataset.edge === "left" || handle.dataset.edge === "right";
    const length = isVertical ? bounds.height : bounds.width;
    const pointer = isVertical
      ? event.clientY - bounds.top
      : event.clientX - bounds.left;
    const inset = Math.min(24, length / 2);
    const offset = Math.min(Math.max(pointer, inset), length - inset);
    if (isVertical) pill.style.top = `${offset}px`;
    else pill.style.left = `${offset}px`;
  }

  /** Turns the handle's line and pill accent while its edge is dragged. */
  function setDragging(handle: HTMLDivElement, isDragging: boolean) {
    handle.querySelectorAll<HTMLElement>("[data-grip-part]").forEach((part) => {
      if (part.dataset.gripPart === "line") {
        part.classList.toggle("border-brs4", !isDragging);
        part.classList.toggle("border-aps1", isDragging);
      } else {
        part.classList.toggle("bg-fgs3", !isDragging);
        part.classList.toggle("bg-aps1", isDragging);
      }
    });
  }

  function getHandleClass(edge: Edge): string {
    const gripClasses = "resizer pointer-events-auto";
    return edge === "left" || edge === "right"
      ? `${gripClasses} top-0 w-3 h-full`
      : `${gripClasses} left-0 w-full h-3`;
  }

  /**
   * To prevents click events on the node which is being resized at the end of the resizing process
   */
  function createOverlay() {
    overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.top = "0";
    overlay.style.left = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.zIndex = "9999";
    document.body.appendChild(overlay);
  }

  function removeOverlay() {
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
  }

  function startResize(e: MouseEvent, edge: Edge) {
    if (!enabled) return;
    resizing = true;
    activeEdge = edge;
    startX = e.clientX;
    startY = e.clientY;
    startWidth = node.offsetWidth;
    startHeight = node.offsetHeight;

    const handle = handles.find((h) => h.dataset.edge === edge);
    if (handle) {
      handle.style.display = "block";
      setDragging(handle, true);
    }

    createOverlay();
    document.addEventListener("mousemove", resize);
    document.addEventListener("mouseup", stopResize);
  }

  function resize(e: MouseEvent) {
    if (!resizing || !activeEdge || !enabled) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    let newWidth = startWidth;
    let newHeight = startHeight;

    const activeHandle = handles.find(
      (handle) => handle.dataset.edge === activeEdge
    );
    const handleBounds = activeHandle?.getBoundingClientRect();

    switch (activeEdge) {
      case "left":
        newWidth = Math.max(minWidth, Math.min(maxWidth, startWidth - dx));
        node.style.width = `${newWidth}px`;
        break;
      case "right":
        newWidth = Math.max(minWidth, Math.min(maxWidth, startWidth + dx));
        node.style.width = `${newWidth}px`;
        break;
      case "top":
        newHeight = Math.max(minHeight, Math.min(maxHeight, startHeight - dy));
        node.style.height = `${newHeight}px`;
        break;
      case "bottom":
        newHeight = Math.max(minHeight, Math.min(maxHeight, startHeight + dy));
        node.style.height = `${newHeight}px`;
        break;
    }

    if (activeHandle) followPointer(activeHandle, e, handleBounds);

    if (onResize) {
      if (newHeight === 0) return;
      const landscapiness = newWidth / newHeight;
      const isPortrait = landscapiness < 1;
      onResize({
        width: newWidth,
        height: newHeight,
        landscapiness,
        isPortrait
      });
    }
  }

  function stopResize() {
    resizing = false;
    handles.forEach((handle) => setDragging(handle, false));
    activeEdge = null;
    document.removeEventListener("mousemove", resize);
    document.removeEventListener("mouseup", stopResize);

    hitAreas.forEach((hitArea) => {
      const edge = hitArea.dataset.edge as Edge;
      const handle = handles.find((h) => h.dataset.edge === edge);

      if (handle && enabled) {
        const isStillHovering =
          hitArea.matches(":hover") || handle.matches(":hover");
        if (!isStillHovering) {
          handle.style.display = "none";
          hitArea.style.backgroundColor = "rgba(0, 0, 0, 0)";
        }
      }
    });

    checkIfAllHandlesHidden();
    removeOverlay();
  }

  function setupHandles() {
    removeHandles();

    handles = edges.map(createHandle);
    hitAreas = edges.map(createHitArea);

    const computedStyle = window.getComputedStyle(node);
    if (computedStyle.position === "static") {
      node.style.position = "relative";
    }

    node.style.overflow = "visible";
  }

  function removeHandles() {
    hoverTimeouts.forEach((timeoutId) => {
      clearTimeout(timeoutId);
    });
    hoverTimeouts.clear();

    handles.forEach((handle) => handle.remove());
    handles = [];
    hitAreas.forEach((area) => area.remove());
    hitAreas = [];
    isAnyHandleVisible = false;
  }

  function updateHandles() {
    if (enabled) {
      setupHandles();
    } else {
      removeHandles();
    }
  }

  function checkIfAllHandlesHidden() {
    const anyVisible = handles.some(
      (handle) => handle.style.display === "block"
    );
    isAnyHandleVisible = anyVisible;
  }

  updateHandles();

  return {
    update(newOptions: ResizableOptions) {
      Object.assign(options, newOptions);
      if (
        newOptions.edges &&
        newOptions.edges.toString() !== edges.toString()
      ) {
        removeHandles();
        edges.length = 0;
        edges.push(...newOptions.edges);
      }
      if (newOptions.enabled !== undefined) {
        enabled = newOptions.enabled;
      }
      if (newOptions.minWidth !== undefined) minWidth = newOptions.minWidth;
      if (newOptions.maxWidth !== undefined) maxWidth = newOptions.maxWidth;
      if (newOptions.minHeight !== undefined) minHeight = newOptions.minHeight;
      if (newOptions.maxHeight !== undefined) maxHeight = newOptions.maxHeight;
      if (newOptions.onResize !== undefined) onResize = newOptions.onResize;
      updateHandles();
    },
    destroy() {
      document.removeEventListener("mousemove", resize);
      document.removeEventListener("mouseup", stopResize);
      removeHandles();
      removeOverlay();
    }
  };
};

export function resizeListener(
  node: HTMLElement | SVGElement,
  callback: (dimensions: ContainerDimensions) => void
) {
  const resizeObserver = new ResizeObserver((entries) => {
    for (let entry of entries) {
      const { width, height } = entry.contentRect;
      if (height === 0) continue;
      const landscapiness = width / height;
      const isPortrait = landscapiness < 1;
      callback({
        width: Math.round(width),
        height: Math.round(height),
        landscapiness,
        isPortrait
      });
    }
  });

  resizeObserver.observe(node);

  return {
    destroy() {
      resizeObserver.disconnect();
    },
    update(newCallback: (dimensions: ContainerDimensions) => void) {
      callback = newCallback;
    }
  };
}
