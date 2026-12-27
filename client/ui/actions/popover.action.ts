import {
  mount,
  tick,
  unmount,
  type Component,
  type ComponentType
} from "svelte";
import { Placement } from "@21n/ui/elements/direction.enum";
import {
  POPOVER_KEEP_OPEN_ATTRIBUTE,
  PopoverTriggerMethod
} from "@21n/ui/actions/popover.type";
import { detectTouchDevice } from "@21n/shared-utils/browser-platform";
import { renderMdAsHtml } from "@21n/ui/elements/markdown/markdown.utils";

interface TooltipReturn {
  update: (newParams: TooltipParams) => void;
  destroy: () => void;
}

interface TooltipParams {
  disabled?: boolean;
  text?: string;
  classList?: string;
  direction?: Placement;
  offsetInPx?: number;
  delay?: number;
  /**
   * If set to true, the tooltip will be enabled only when the text is truncated
   */
  isEnableOnlyOnTruncate?: boolean;
  isLarger?: boolean;
  isAllowTextWrap?: boolean;
  /**
   * Shows the text as plain text instead of rendering it as Markdown; use it
   * for user-provided text such as record names.
   */
  isPlainText?: boolean;
  /**
   * Shows the tooltip to a mouse or pen in every browser, also one that
   * supports touch, and never to a finger. Without it, a browser that supports
   * touch gets no tooltip at all. Read once, when the action starts.
   */
  isPerPointer?: boolean;
  /** Clears a pending or visible tooltip when its trigger is activated. */
  isDismissOnClick?: boolean;
}

interface TooltipReturn {
  update: (newParams: TooltipParams) => void;
  destroy: () => void;
}

type TooltipPlacement =
  | Placement.Top
  | Placement.Bottom
  | Placement.Left
  | Placement.Right;

type PopoverComponentConstructor = ComponentType | Component<any>;

function propagateNavEvent(id: string) {
  window.dispatchEvent(
    new CustomEvent("event", {
      detail: {
        event: "nav",
        value: {
          path: id
        }
      }
    })
  );
}

export function tooltip(
  node: HTMLElement,
  params: TooltipParams
): TooltipReturn {
  const isPerPointer = params.isPerPointer ?? false;
  if (!isPerPointer && (detectTouchDevice() || "ontouchstart" in window)) {
    return {
      update: () => {},
      destroy: () => {}
    };
  }

  let tooltipElement: HTMLDivElement | null = null;
  let showTimeout: ReturnType<typeof setTimeout> | null = null;
  let hoverToken = 0;
  let isTouchPointer = false;
  let {
    text,
    classList = "",
    offsetInPx = 10,
    delay = 300,
    disabled = false,
    isDismissOnClick = false,
    isEnableOnlyOnTruncate = false,
    isLarger = false,
    isAllowTextWrap = false,
    isPlainText = false
  } = params;
  let direction = normalizeTooltipPlacement(params.direction ?? Placement.Bottom);
  let baseClassList =
    "fixed z-50 px-3 bg-fgs2 text-bgs1 shadow-md rounded-md pointer-events-none opacity-0 transition-opacity duration-200 tooltip";
  if (isAllowTextWrap) {
    baseClassList += " whitespace-normal";
  } else {
    baseClassList += " whitespace-nowrap";
  }
  if (isLarger) {
    baseClassList += " py-2 text-b2 max-w-lg";
  } else {
    baseClassList += " py-1 text-b3 max-w-md";
  }
  function removeTooltip(): void {
    hoverToken += 1;
    if (showTimeout !== null) {
      clearTimeout(showTimeout);
      showTimeout = null;
    }
    if (tooltipElement?.parentNode) {
      tooltipElement.parentNode.removeChild(tooltipElement);
    }
    tooltipElement = null;
  }

  function createTooltip(): void {
    removeTooltip();
    if (!text || disabled) return;
    if (isEnableOnlyOnTruncate && node.scrollWidth <= node.clientWidth) return;
    tooltipElement = document.createElement("div");
    if (isPlainText) {
      tooltipElement.textContent = text;
    } else {
      tooltipElement.innerHTML = renderMdAsHtml(text);
    }
    tooltipElement.className = `${baseClassList} ${classList}`;
    const tooltipsContainer = resolveRootElementById(node, "tooltips");
    if (tooltipsContainer) {
      tooltipsContainer.appendChild(tooltipElement);
    } else {
      node.appendChild(tooltipElement);
    }
  }

  function positionTooltip(): void {
    if (!tooltipElement) return;

    const rect = node.getBoundingClientRect();
    const tooltipRect = tooltipElement.getBoundingClientRect();

    let left = 0;
    let top = 0;
    let actualDirection = direction;

    function calculatePosition(dir: TooltipPlacement): {
      left: number;
      top: number;
      fits: boolean;
    } {
      switch (dir) {
        case Placement.Top:
          left = rect.left + rect.width / 2 - tooltipRect.width / 2;
          top = rect.top - tooltipRect.height - offsetInPx;
          return {
            left,
            top,
            fits:
              top >= 0 &&
              left >= 0 &&
              left + tooltipRect.width <= window.innerWidth
          };
        case Placement.Bottom:
          left = rect.left + rect.width / 2 - tooltipRect.width / 2;
          top = rect.bottom + offsetInPx;
          return {
            left,
            top,
            fits:
              top + tooltipRect.height <= window.innerHeight &&
              left >= 0 &&
              left + tooltipRect.width <= window.innerWidth
          };
        case Placement.Left:
          left = rect.left - tooltipRect.width - offsetInPx;
          top = rect.top + rect.height / 2 - tooltipRect.height / 2;
          return {
            left,
            top,
            fits:
              left >= 0 &&
              top >= 0 &&
              top + tooltipRect.height <= window.innerHeight
          };
        case Placement.Right:
          left = rect.right + offsetInPx;
          top = rect.top + rect.height / 2 - tooltipRect.height / 2;
          return {
            left,
            top,
            fits:
              left + tooltipRect.width <= window.innerWidth &&
              top >= 0 &&
              top + tooltipRect.height <= window.innerHeight
          };
      }
      return { left, top, fits: false };
    }

    let position = calculatePosition(actualDirection);

    if (!position?.fits) {
      const oppositeDirections: Record<TooltipPlacement, TooltipPlacement> = {
        [Placement.Top]: Placement.Bottom,
        [Placement.Bottom]: Placement.Top,
        [Placement.Left]: Placement.Right,
        [Placement.Right]: Placement.Left
      };

      actualDirection = oppositeDirections[actualDirection];
      position = calculatePosition(actualDirection);

      // If opposite direction also doesn't fit, try to adjust within the original direction
      if (!position?.fits) {
        position = calculatePosition(direction);
        if (
          direction === Placement.Top ||
          direction === Placement.Bottom
        ) {
          position.left = Math.max(
            offsetInPx,
            Math.min(
              position.left,
              window.innerWidth - tooltipRect.width - offsetInPx
            )
          );
        } else if (position) {
          position.top = Math.max(
            offsetInPx,
            Math.min(
              position.top,
              window.innerHeight - tooltipRect.height - offsetInPx
            )
          );
        }
      }
    }

    tooltipElement.style.left = `${position?.left}px`;
    tooltipElement.style.top = `${position?.top}px`;
  }

  function showTooltip(): void {
    if (tooltipElement) tooltipElement.style.opacity = "1";
  }

  function hideTooltip(): void {
    if (tooltipElement) tooltipElement.style.opacity = "0";
  }

  /**
   * A tap also sends mouse events once the finger is lifted, so the last
   * pointer to enter tells a finger from a mouse.
   */
  function onPointerEnter(event: PointerEvent): void {
    isTouchPointer = event.pointerType === "touch";
  }

  function onMouseEnter(): void {
    if (isTouchPointer) return;
    createTooltip();
    if (!tooltipElement) return;
    const token = hoverToken;
    tick().then(() => {
      if (token !== hoverToken || !tooltipElement) return;
      positionTooltip();
      showTimeout = setTimeout(() => {
        showTimeout = null;
        if (token !== hoverToken) return;
        showTooltip();
      }, delay);
    });
  }

  function onMouseLeave(): void {
    removeTooltip();
  }

  function onClick(): void {
    if (isDismissOnClick) removeTooltip();
  }

  if (isPerPointer) node.addEventListener("pointerenter", onPointerEnter);
  node.addEventListener("mouseenter", onMouseEnter);
  node.addEventListener("mouseleave", onMouseLeave);
  node.addEventListener("click", onClick, true);

  return {
    update(newParams: TooltipParams): void {
      const {
        text: nextText,
        classList: nextClassList = "",
        direction: nextDirection = Placement.Top,
        offsetInPx: nextOffsetInPx = 10,
        delay: nextDelay = 300,
        disabled: nextDisabled = false,
        isDismissOnClick: nextIsDismissOnClick = false,
        isLarger: nextIsLarger = false,
        isPlainText: nextIsPlainText = false
      } = newParams;
      text = nextText;
      classList = nextClassList;
      direction = normalizeTooltipPlacement(nextDirection);
      offsetInPx = nextOffsetInPx;
      delay = nextDelay;
      disabled = nextDisabled;
      isDismissOnClick = nextIsDismissOnClick;
      isLarger = nextIsLarger;
      isPlainText = nextIsPlainText;
      if (disabled) {
        removeTooltip();
        return;
      }
      if (tooltipElement) {
        tooltipElement.textContent = text ?? null;
        tooltipElement.className = `${baseClassList} ${classList}`;
        positionTooltip();
      }
    },
    destroy(): void {
      node.removeEventListener("pointerenter", onPointerEnter);
      node.removeEventListener("mouseenter", onMouseEnter);
      node.removeEventListener("mouseleave", onMouseLeave);
      node.removeEventListener("click", onClick, true);
      removeTooltip();
    }
  };
}

function documentDimensions() {
  const body = document.body;
  const html = document.documentElement;

  const documentWidth = Math.max(
    body.scrollWidth,
    body.offsetWidth,
    html.clientWidth,
    html.scrollWidth,
    html.offsetWidth
  );

  const documentHeight = Math.max(
    body.scrollHeight,
    body.offsetHeight,
    html.clientHeight,
    html.scrollHeight,
    html.offsetHeight
  );

  return { documentWidth, documentHeight };
}

function normalizeTooltipPlacement(direction: Placement): TooltipPlacement {
  switch (direction) {
    case Placement.Top:
    case Placement.Bottom:
    case Placement.Left:
    case Placement.Right:
      return direction;
    default:
      return Placement.Top;
  }
}

function resolveRootElementById(
  node: HTMLElement,
  id: string
): HTMLElement | null {
  const root = node.getRootNode();
  if (root instanceof Document || root instanceof ShadowRoot) {
    const element = root.getElementById(id);
    return element instanceof HTMLElement ? element : null;
  }
  return null;
}

/** A shown popover or menu, with the element that opened it. */
export interface PopoverLayer {
  element: HTMLElement;
  trigger?: Element;
}

/**
 * Stacking order of a submenu opened from a row inside a constrained-width
 * sheet, which draws its overlay at 60 and itself at 70: above both, so the
 * submenu's options stay visible and take the pointer.
 */
const CW_MODAL_SUBMENU_Z_INDEX = "80";

/**
 * Popovers and menus shown now, oldest first, so a key handler such as a
 * context menu's can tell which layer a key belongs to. Hover-only popovers
 * take no keys and are left out.
 */
export const popoverLayers: PopoverLayer[] = [];

/**
 * Adds a layer and drops popover layers whose element has left the page. A
 * menu's own layer, which has no trigger, stays while the menu is moved
 * between containers; the menu removes it when it unmounts.
 */
export function addPopoverLayer(layer: PopoverLayer) {
  for (let index = popoverLayers.length - 1; index >= 0; index--) {
    const { element, trigger } = popoverLayers[index];
    if (trigger && !element.isConnected) popoverLayers.splice(index, 1);
  }
  popoverLayers.push(layer);
}

export function removePopoverLayer(
  match: HTMLElement | ((element: HTMLElement) => boolean)
) {
  for (let index = popoverLayers.length - 1; index >= 0; index--) {
    const { element } = popoverLayers[index];
    if (typeof match === "function" ? match(element) : element === match)
      popoverLayers.splice(index, 1);
  }
}

type Content = string | HTMLElement | PopoverComponentConstructor;

interface PopoverParams {
  placement?: Placement;
  isSpanToTriggerWidth?: boolean;
  offsetInPx?: number;
  /**
   * If set to true, the popover will be rendered at the bottom of the trigger element for constrained width context
   */
  isRenderAsModalForCW?: boolean;
  cwModalPosition?: Placement.Bottom | Placement.Top;
  content: Content;
  triggerMethod?: PopoverTriggerMethod[];
  componentProps?: Record<string, any>;
  groupId?: string;
  id?: string;
  /**
   * If set to true, the popover will be rendered as a sibling of the trigger element. By default, popovers are rendered in popovers container to avoid z-index issues with other elements in the DOM.
   */
  isRenderAsSibling?: boolean;
  /**
   * When set, the popover will hide when hovering over any DOM element with this class name and will not hide on hovering out of the trigger element
   */
  classForHoverDismissal?: string;
  /**
   * If set to true, the popover will be rendered in the secondary popovers container.
   */
  isSecondary?: boolean;
  /**
   * Delay in milliseconds before showing the popover on hover.
   */
  delay?: number;
}

export function popover(node: HTMLElement, params: PopoverParams) {
  let popoverElement: HTMLElement | null = null;
  let component: Record<string, any> | null = null;
  let {
    placement = Placement.BottomCenter,
    isSpanToTriggerWidth = false,
    offsetInPx = 4,
    isRenderAsModalForCW = false,
    cwModalPosition = Placement.Bottom,
    content,
    triggerMethod = [PopoverTriggerMethod.CLICK],
    componentProps = {},
    groupId = "popover",
    id = "popover",
    isRenderAsSibling = false,
    classForHoverDismissal = "",
    isSecondary = false,
    delay = 0
  } = params;

  let isShown = false;
  let lastTriggeredBy: PopoverTriggerMethod | null = null;
  let popoverContainer =
    document.getElementById("popovers") ??
    resolveRootElementById(node, "popovers");
  let secondaryPopoverContainer =
    document.getElementById("secondary-popovers") ??
    resolveRootElementById(node, "secondary-popovers");
  let cwModalOverlay: HTMLDivElement | null = null;
  let hoverDelay = delay ?? 0;
  let hoverDelayTimeout: number | null = null;

  function clearHoverDelayTimeout() {
    if (hoverDelayTimeout !== null) {
      clearTimeout(hoverDelayTimeout);
      hoverDelayTimeout = null;
    }
  }

  function isHoverOnlyTrigger() {
    return (
      triggerMethod.includes(PopoverTriggerMethod.HOVER) &&
      !triggerMethod.includes(PopoverTriggerMethod.CLICK) &&
      !triggerMethod.includes(PopoverTriggerMethod.RIGHT_CLICK)
    );
  }

  function hideHoverOnlyPopoverOnTriggerClick() {
    if (isHoverOnlyTrigger() && (isShown || popoverElement)) {
      hidePopover("trigger click");
    }
  }

  async function createPopover(): Promise<void> {
    popoverElement = document.createElement("div");
    if (isRenderAsModalForCW && window.innerWidth < 800) {
      popoverElement.className =
        "fixed rounded-t-md overflow-hidden popover cw-modal pb-8 bg-bgs1";
    } else {
      popoverElement.className =
        "fixed shadow-lg rounded-md overflow-hidden popover";
    }
    if (isHoverOnlyTrigger()) {
      popoverElement.classList.add("pointer-events-none");
    }
    popoverElement.style.zIndex =
      isSecondary && node.closest(".popover.cw-modal")
        ? CW_MODAL_SUBMENU_Z_INDEX
        : "50";
    popoverElement.id = id;
    popoverElement.setAttribute("data-group-id", groupId);
    const container = isSecondary
      ? secondaryPopoverContainer
      : popoverContainer;
    if (isRenderAsSibling && node.parentNode) {
      node.parentNode.insertBefore(popoverElement, node.nextSibling);
    } else if (container) {
      container.innerHTML = "";
      container?.appendChild(popoverElement);
    }
    if (!isHoverOnlyTrigger())
      addPopoverLayer({ element: popoverElement, trigger: node });

    if (typeof content === "string") {
      popoverElement.textContent = content;
    } else if (content instanceof HTMLElement) {
      popoverElement.appendChild(content);
    } else if (typeof content === "function") {
      component = mount(content, {
        target: popoverElement,
        props: {
          ...componentProps,
          isPopoverContext: true,
          // A dedicated name, so content that already takes onClose keeps it.
          closePopover: () => hidePopover("close")
        }
      });
    }

    await tick();
  }

  /**
   *
   *
   * For isRenderAsModalForCW, the popover will be rendered at the bottom of the screen as bottom sheet on mobile devices. Removed 12px margin so that the popover takes the entire width to resemble native sheets.
   *
   * @returns
   */
  function positionPopover(): void {
    if (!popoverElement) return;

    const triggerRect = node.getBoundingClientRect();
    popoverElement.style.display = "block";
    popoverElement.style.opacity = "0";

    let popRect = popoverElement.getBoundingClientRect();
    const { documentWidth, documentHeight } = documentDimensions();
    if (isRenderAsModalForCW && window.innerWidth < 800) {
      cwModalOverlay = document.createElement("div");
      cwModalOverlay.className = "fixed inset-0 bg-black bg-opacity-60";
      cwModalOverlay.style.zIndex = "60";
      cwModalOverlay.style.opacity = "0";
      cwModalOverlay.style.transition =
        "opacity 0.2s cubic-bezier(0.23, 1, 0.32, 1)";
      document.body.appendChild(cwModalOverlay);

      // const finalTop = window.innerHeight - popRect.height - 42;
      const finalTop = window.innerHeight - popRect.height;
      popoverElement.style.position = "fixed";
      popoverElement.style.transition =
        "all 0.2s cubic-bezier(0.23, 1, 0.32, 1)";
      popoverElement.style.left = `0px`;
      // popoverElement.style.margin = "12px";
      // popoverElement.style.width = `${documentWidth - 24}px`;
      popoverElement.style.width = "100%";
      popoverElement.style.opacity = "0";
      popoverElement.style.zIndex = "70";

      if (cwModalPosition === Placement.Bottom) {
        popoverElement.style.top = `${window.innerHeight}px`;
        // popoverElement.style.bottom = "auto";
        popoverElement.style.bottom = "0px";
      } else {
        popoverElement.style.top = `-${popRect.height}px`;
        popoverElement.style.bottom = "auto";
      }

      popoverElement.offsetHeight;
      const element = popoverElement;
      requestAnimationFrame(() => {
        if (element) {
          if (cwModalPosition === Placement.Bottom) {
            element.style.top = `${finalTop}px`;
          } else {
            element.style.top = "60px";
            element.style.height = "fit-content";
          }
          element.style.opacity = "1";
          if (cwModalOverlay) cwModalOverlay.style.opacity = "1";
        }
      });

      const handleOverlayClick = () => {
        hidePopover();
      };
      cwModalOverlay.addEventListener("click", handleOverlayClick);

      return;
    }

    const isStartAligned = placement === Placement.RightStart;
    let adjustedPlacement = isStartAligned ? Placement.Right : placement;
    resetPosition();
    adjustIfNotEnoughTop();
    adjustIfNotEnoughBottom();
    adjustIfVerticalSpaceNotEnough();

    if (!isSpanToTriggerWidth) {
      if (
        adjustedPlacement === Placement.Right &&
        documentWidth - triggerRect.right < popRect.width
      ) {
        adjustedPlacement = Placement.Left;
      } else if (
        adjustedPlacement === Placement.Left &&
        triggerRect.left < popRect.width
      ) {
        adjustedPlacement = Placement.Right;
      }

      if (
        adjustedPlacement === Placement.BottomCenter ||
        adjustedPlacement === Placement.TopCenter
      ) {
        if (documentWidth - triggerRect.right < popRect.width / 2) {
          if (adjustedPlacement === Placement.BottomCenter)
            adjustedPlacement = Placement.BottomRight;
          if (adjustedPlacement === Placement.TopCenter)
            adjustedPlacement = Placement.TopRight;
        }
        if (triggerRect.left < popRect.width / 2) {
          if (adjustedPlacement === Placement.BottomCenter)
            adjustedPlacement = Placement.BottomLeft;
          if (adjustedPlacement === Placement.TopCenter)
            adjustedPlacement = Placement.TopLeft;
        }
      }
    }

    if (
      adjustedPlacement === Placement.BottomLeft ||
      adjustedPlacement === Placement.TopLeft
    ) {
      popoverElement.style.left = `${triggerRect.left}px`;
    } else if (
      adjustedPlacement === Placement.BottomRight ||
      adjustedPlacement === Placement.TopRight
    ) {
      popoverElement.style.right = `${documentWidth - triggerRect.right}px`;
    }
    if (
      adjustedPlacement === Placement.TopLeft ||
      adjustedPlacement === Placement.TopRight ||
      adjustedPlacement === Placement.TopCenter
    ) {
      popoverElement.style.bottom = `${documentHeight - triggerRect.top + offsetInPx}px`;
    } else if (
      adjustedPlacement === Placement.BottomLeft ||
      adjustedPlacement === Placement.BottomRight ||
      adjustedPlacement === Placement.BottomCenter
    ) {
      popoverElement.style.top = `${triggerRect.bottom + offsetInPx}px`;
    }

    adjustIfHeightOrWidthAboveDocument();
    popRect = popoverElement.getBoundingClientRect();

    if (adjustedPlacement === Placement.Right) {
      popoverElement.style.left = `${triggerRect.right + offsetInPx}px`;
    } else if (adjustedPlacement === Placement.Left) {
      popoverElement.style.right = `${documentWidth - triggerRect.left + offsetInPx}px`;
    } else if (
      adjustedPlacement === Placement.TopCenter ||
      adjustedPlacement === Placement.BottomCenter
    ) {
      if (isSpanToTriggerWidth) {
        popoverElement.style.left = `${triggerRect.left}px`;
      } else {
        popoverElement.style.left = `${triggerRect.left + triggerRect.width / 2 - popRect.width / 2}px`;
      }
    }

    if (
      adjustedPlacement === Placement.Left ||
      adjustedPlacement === Placement.Right
    ) {
      if (isStartAligned) {
        const viewport = window.visualViewport;
        const visibleTop = viewport?.offsetTop ?? 0;
        const visibleBottom =
          visibleTop + (viewport?.height ?? window.innerHeight);
        const top = Math.min(
          triggerRect.top - offsetInPx,
          visibleBottom - popRect.height - 6
        );
        popoverElement.style.top = `${Math.max(visibleTop + 6, top)}px`;
      } else if (triggerRect.top < popRect.height / 2) {
        popoverElement.style.top = "6px";
      } else if (documentHeight - triggerRect.bottom < popRect.height / 2) {
        popoverElement.style.bottom = "6px";
      } else {
        popoverElement.style.top = `${triggerRect.top + triggerRect.height / 2 - popRect.height / 2}px`;
      }
    }
    popRect = popoverElement.getBoundingClientRect();
    if (popRect.left < 0) {
      popoverElement.style.left = "6px";
      popoverElement.style.right = "";
    } else if (popRect.right > documentWidth) {
      popoverElement.style.right = "6px";
      popoverElement.style.left = "";
    }

    if (isSpanToTriggerWidth)
      popoverElement.style.width = `${triggerRect.width}px`;
    popoverElement.style.opacity = "1";

    function resetPosition(): void {
      if (!popoverElement) return;
      popoverElement.style.left = "";
      popoverElement.style.top = "";
      popoverElement.style.right = "";
      popoverElement.style.bottom = "";
    }

    /**
     * Adjusts the placement if the top space is not enough
     */
    function adjustIfNotEnoughTop(): void {
      if (
        !(
          [Placement.TopLeft, Placement.TopRight, Placement.TopCenter].includes(
            placement
          ) &&
          triggerRect.top < popRect.height &&
          documentHeight - triggerRect.bottom >= popRect.height
        )
      ) {
        return;
      }
      switch (placement) {
        case Placement.TopLeft:
          adjustedPlacement = Placement.BottomLeft;
          break;
        case Placement.TopRight:
          adjustedPlacement = Placement.BottomRight;
          break;
        case Placement.TopCenter:
          adjustedPlacement = Placement.BottomCenter;
          break;
      }
    }

    /**
     * Adjusts the placement if the bottom space is not enough
     */
    function adjustIfNotEnoughBottom(): void {
      if (
        !(
          [
            Placement.BottomLeft,
            Placement.BottomRight,
            Placement.BottomCenter
          ].includes(placement) &&
          documentHeight - triggerRect.bottom < popRect.height &&
          triggerRect.top >= popRect.height
        )
      ) {
        return;
      }
      switch (placement) {
        case Placement.BottomCenter:
          adjustedPlacement = Placement.TopCenter;
          break;
        case Placement.BottomLeft:
          adjustedPlacement = Placement.TopLeft;
          break;
        case Placement.BottomRight:
          adjustedPlacement = Placement.TopRight;
          break;
      }
    }

    /**
     * Adjusts the placement if the vertical space is not enough
     *
     * Ignores if `isSpanToTriggerWidth` is true as this should render either on top or bottom of the trigger element and spanning to the width of the trigger element
     */
    function adjustIfVerticalSpaceNotEnough(): void {
      if (
        ![
          Placement.TopLeft,
          Placement.TopRight,
          Placement.TopCenter,
          Placement.BottomCenter,
          Placement.BottomLeft,
          Placement.BottomRight
        ].includes(placement)
      ) {
        return;
      }
      if (
        triggerRect.top < popRect.height &&
        documentHeight - triggerRect.bottom < popRect.height
      ) {
        if (documentWidth - triggerRect.right >= popRect.width)
          adjustedPlacement = Placement.Right;
        else if (triggerRect.left >= popRect.width)
          adjustedPlacement = Placement.Left;
      }
    }

    function adjustIfHeightOrWidthAboveDocument(): void {
      if (!popoverElement) return;
      if (popRect.width > documentWidth) {
        popoverElement.style.width = `${documentWidth - 12}px`;
      }
      if (popRect.height > documentHeight) {
        popoverElement.style.height = `${documentHeight - 12}px`;
      }
    }
  }

  async function showPopover(e?: any): Promise<void> {
    try {
      clearHoverDelayTimeout();
      if (popoverElement && !popoverElement.isConnected) {
        removePopoverLayer(popoverElement);
        popoverElement = null;
        if (component) {
          void unmount(component);
          component = null;
        }
      }
      if (!popoverElement) await createPopover();
      positionPopover();
      isShown = true;
      triggerChangeEvent();
      document.addEventListener("click", handleOutsideClickv2);
    } catch (e) {
      console.error("showPopover", e);
    }
  }

  function hidePopover(e?: any): void {
    // console.log("hidePopover", e);
    clearHoverDelayTimeout();
    if (popoverElement) {
      removePopoverLayer(popoverElement);
      try {
        if (typeof popoverElement.remove === "function") {
          popoverElement.remove();
        } else if (popoverElement.parentNode) {
          popoverElement.parentNode.removeChild(popoverElement);
        }
      } catch (e) {
        console.error("hidePopover", e);
      }
      popoverElement = null;
      if (component) {
        void unmount(component);
        component = null;
      }
    }
    if (cwModalOverlay) {
      cwModalOverlay.style.opacity = "0";
      cwModalOverlay.remove();
      propagateNavEvent("popover");
    }
    isShown = false;
    triggerChangeEvent();
    document.removeEventListener("click", handleOutsideClickv2);
  }

  function triggerChangeEvent(): void {
    const event = new CustomEvent("change", {
      detail: { open: isShown }
    });
    node.dispatchEvent(event);
  }

  function handleOutsideClick(event: MouseEvent): void {
    if (
      popoverElement &&
      !popoverElement.contains(event.target as Node) &&
      !node.contains(event.target as Node)
    ) {
      hidePopover("outside click");
    }
  }

  /**
   * Hides the popover on a click outside it and its trigger. Clicks on an
   * element marked to keep popovers open, such as a submenu opened from this
   * one, leave it open. Clicks on `svg` and `path` elements are ignored for
   * now, since they can't be placed reliably inside or outside.
   */
  function handleOutsideClickv2(event: MouseEvent): void {
    const target = resolveClickTarget(event);
    if (!target || !popoverElement || !node) return;
    if (target.closest(`[${POPOVER_KEEP_OPEN_ATTRIBUTE}]`)) return;
    const tagName = target.tagName.toLowerCase();
    if (tagName === "path" || tagName === "svg") return;
    if (
      !popoverElement.contains(target) &&
      !node.contains(target) &&
      !target.getAttribute("data-popover-id")
    ) {
      hidePopover("outside click");
    }
  }

  function handleTrigger(event: MouseEvent | TouchEvent): void {
    if (
      triggerMethod.includes(PopoverTriggerMethod.CLICK) &&
      event.type === "click"
    ) {
      event.preventDefault();
      if (isShown && lastTriggeredBy === PopoverTriggerMethod.CLICK) {
        hidePopover("click");
        lastTriggeredBy = null;
        return;
      } else if (isShown) {
        lastTriggeredBy = PopoverTriggerMethod.CLICK;
      } else if (!isShown) {
        showPopover(event);
        lastTriggeredBy = PopoverTriggerMethod.CLICK;
      }
    } else if (
      triggerMethod.includes(PopoverTriggerMethod.RIGHT_CLICK) &&
      event.type === "contextmenu"
    ) {
      event.preventDefault();
      lastTriggeredBy = PopoverTriggerMethod.RIGHT_CLICK;
      isShown ? hidePopover("right click") : showPopover();
    } else if (
      triggerMethod.includes(PopoverTriggerMethod.HOVER) &&
      event.type === "mouseenter"
    ) {
      clearHoverDelayTimeout();
      if (hoverDelay > 0) {
        hoverDelayTimeout = window.setTimeout(() => {
          showPopover();
          hoverDelayTimeout = null;
        }, hoverDelay);
      } else {
        showPopover();
      }
    } else if (
      triggerMethod.includes(PopoverTriggerMethod.HOVER) &&
      event.type === "mouseleave"
    ) {
      clearHoverDelayTimeout();
      if (
        isShown &&
        !classForHoverDismissal &&
        !(
          triggerMethod.includes(PopoverTriggerMethod.CLICK) &&
          lastTriggeredBy === PopoverTriggerMethod.CLICK
        )
      )
        hidePopover();
    }
  }

  function setupEventListeners(): void {
    if (triggerMethod.includes(PopoverTriggerMethod.HOVER)) {
      node.addEventListener("mouseenter", handleTrigger);
      node.addEventListener("mouseleave", handleTrigger);
    }
    if (triggerMethod.includes(PopoverTriggerMethod.CLICK)) {
      node.addEventListener("click", handleTrigger);
    }
    if (triggerMethod.includes(PopoverTriggerMethod.RIGHT_CLICK)) {
      node.addEventListener("contextmenu", handleTrigger);
    }
    if (isHoverOnlyTrigger()) {
      node.addEventListener("click", hideHoverOnlyPopoverOnTriggerClick);
    }
    node.addEventListener("hide", hidePopover);
    node.addEventListener("show", showPopover);

    if (classForHoverDismissal) {
      document.addEventListener("mouseenter", handleClassHoverDismissal, true);
    }
  }

  /**
   * Hides the popover when the pointer enters another element with the
   * dismissal class, such as a sibling menu item. Elements inside the popover
   * itself, such as the items of a submenu, keep it open.
   */
  function handleClassHoverDismissal(event: MouseEvent): void {
    if (!isShown || !classForHoverDismissal) return;

    const target = event.target as Element;
    if (
      target &&
      target.classList &&
      target.classList.contains(classForHoverDismissal) &&
      !popoverElement?.contains(target)
    ) {
      hidePopover("class hover dismissal");
    }
  }

  function removeEventListeners(): void {
    if (triggerMethod.includes(PopoverTriggerMethod.HOVER)) {
      node.removeEventListener("mouseenter", handleTrigger);
      node.removeEventListener("mouseleave", handleTrigger);
    }
    if (triggerMethod.includes(PopoverTriggerMethod.CLICK)) {
      node.removeEventListener("click", handleTrigger);
    }
    if (triggerMethod.includes(PopoverTriggerMethod.RIGHT_CLICK)) {
      node.removeEventListener("contextmenu", handleTrigger);
    }
    node.removeEventListener("click", hideHoverOnlyPopoverOnTriggerClick);
    node.removeEventListener("hide", hidePopover);
    node.removeEventListener("show", showPopover);

    if (classForHoverDismissal) {
      document.removeEventListener(
        "mouseenter",
        handleClassHoverDismissal,
        true
      );
    }
    clearHoverDelayTimeout();
  }

  setupEventListeners();
  const actionMap = new WeakMap();
  actionMap.set(node, { show: showPopover, hide: hidePopover });

  if (triggerMethod.includes(PopoverTriggerMethod.SHOW_BY_DEFAULT)) {
    showPopover();
  }

  return {
    update(newParams: PopoverParams): void {
      ({
        placement = Placement.BottomCenter,
        isSpanToTriggerWidth = false,
        offsetInPx = 4,
        content,
        triggerMethod = [PopoverTriggerMethod.CLICK],
        componentProps = {},
        groupId = "popover",
        id = "popover",
        isRenderAsSibling = false,
        isRenderAsModalForCW = false,
        cwModalPosition = Placement.Bottom,
        classForHoverDismissal = "",
        isSecondary = false,
        delay = 0
      } = newParams);
      hoverDelay = delay ?? 0;
      //TODO - troubleshoot the root casue. Temporary fix added for date picker popover when rendered as bottom on mobile is adding many overlays on update trigger.
      if (popoverElement && !isRenderAsModalForCW) {
        positionPopover();
      }
    },
    destroy(): void {
      removeEventListeners();
      hidePopover("destroy");
    }
  };
}

export { PopoverTriggerMethod as TriggerMethod };

/**
 * The element a document click landed on, or its parent for a text node.
 * Undefined for clicks inside a browser extension's overlay, which are never
 * outside clicks.
 */
function resolveClickTarget(event: MouseEvent): Element | undefined {
  const targetNode = event.target;
  if (!(targetNode instanceof Node) || targetNode.nodeName === "PLASMO-CSUI") {
    return undefined;
  }
  return targetNode instanceof Element
    ? targetNode
    : (targetNode.parentElement ?? undefined);
}
