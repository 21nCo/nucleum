import { areElementSingleKeysEnabled } from "@21n/ui/hosts/shortcut-host";
import {
  isItemNavigationKey,
  resolveItemNavigationIndex,
  resolveItemRange
} from "@21n/ui/actions/item-navigation";
import {
  isTextElement,
  resolveDialogOnFront,
  resolveModalOnFront
} from "@21n/ui/actions/interaction-dom";

/** Callbacks a list of items gives the keyboard highlight. */
export interface ItemNavigationConfig {
  /** Selector for the navigable items inside the node. */
  itemSelector: string;
  /** Opens a highlighted item on Enter; the event carries the modifiers. */
  onOpen?: (element: HTMLElement, event: KeyboardEvent) => void;
  /** Toggles bulk selection of a highlighted item on Space. */
  onToggle?: (element: HTMLElement) => void;
  /**
   * Extends bulk selection over a range on Shift+arrows. `isNewRange` is true
   * on the first press of a range, so the caller can keep what was selected
   * before it.
   */
  onExtend?: (
    elements: HTMLElement[],
    isNewRange: boolean,
    anchor: HTMLElement
  ) => void;
  /** Whether a bulk selection exists, which Escape clears before the highlight. */
  hasSelection?: () => boolean;
}

type ItemNavigationEntry = {
  node: HTMLElement;
  config: ItemNavigationConfig;
  highlightedKey: string | undefined;
  isShown: boolean;
  anchorKey: string | undefined;
  observer: MutationObserver;
};

const highlightAttribute = "data-item-highlighted";
const stickyTitleSelector = "[data-item-navigation-sticky-title]";

/** Event dispatched on the highlighted item to ask it to open its menu. */
export const itemMenuEvent = "itemmenu";

function isMenuKey(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey) return false;
  if (event.key === "ContextMenu") return true;
  if (event.key === "F10") return event.shiftKey;
  return (
    event.key === "." && !event.shiftKey && areElementSingleKeysEnabled()
  );
}
const entries: ItemNavigationEntry[] = [];
let lastInteracted: ItemNavigationEntry | undefined;
let suppressedBy: Element | undefined;
let suppressedAt: string | undefined;
let isListening = false;

/**
 * Laid out and not hidden by visibility, which keeps an element's boxes, so a
 * visibility:hidden list or item takes neither the keys nor the highlight.
 */
function isShownElement(element: Element) {
  return (
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible"
  );
}

function resolveItems(entry: ItemNavigationEntry) {
  return Array.from(
    entry.node.querySelectorAll<HTMLElement>(entry.config.itemSelector)
  ).filter(isShownElement);
}

/** Returns an item's stable navigation key, with its DOM ID as a fallback. */
export function resolveItemKey(element: HTMLElement) {
  return element.dataset.id ?? element.id;
}

function isVisible(node: HTMLElement) {
  return node.isConnected && isShownElement(node);
}

function hasOpenPopover() {
  return Array.from(document.querySelectorAll(".popover")).some(
    (element) =>
      !element.classList.contains("pointer-events-none") &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden"
  );
}

function resolveFrontLayer() {
  return resolveDialogOnFront() ?? resolveModalOnFront();
}

function isReachable(entry: ItemNavigationEntry, layer: Element | null) {
  if (!isVisible(entry.node)) return false;
  if (entry.node.closest("[inert], [aria-hidden='true']")) return false;
  return layer ? layer.contains(entry.node) : true;
}

function isNavigationSuppressed() {
  if (
    suppressedBy?.isConnected &&
    suppressedBy.getClientRects().length > 0 &&
    suppressedAt === location.href
  )
    return true;
  suppressedBy = undefined;
  return false;
}

function resolveActiveEntry(): ItemNavigationEntry | undefined {
  const layer = resolveFrontLayer();
  if (lastInteracted && isReachable(lastInteracted, layer))
    return lastInteracted;
  for (let index = entries.length - 1; index >= 0; index--) {
    if (isReachable(entries[index], layer)) return entries[index];
  }
  return undefined;
}

function paintHighlight(entry: ItemNavigationEntry) {
  const shownKey = entry.isShown ? entry.highlightedKey : undefined;
  for (const element of entry.node.querySelectorAll<HTMLElement>(
    `[${highlightAttribute}]`
  )) {
    if (resolveItemKey(element) === shownKey) continue;
    element.removeAttribute(highlightAttribute);
    element.removeAttribute("aria-current");
  }
  if (shownKey === undefined) return;
  const element = resolveItems(entry).find(
    (item) => resolveItemKey(item) === shownKey
  );
  if (!element || element.hasAttribute(highlightAttribute)) return;
  element.setAttribute(highlightAttribute, "true");
  element.setAttribute("aria-current", "true");
}

function clearHighlight(entry: ItemNavigationEntry) {
  entry.highlightedKey = undefined;
  entry.isShown = false;
  entry.anchorKey = undefined;
  paintHighlight(entry);
}

/** Controls that use the arrow, Enter or Space keys themselves. */
const keyedControlSelector = [
  "select",
  "audio[controls]",
  "video[controls]",
  "[role='listbox']",
  "[role='option']",
  "[role='menu']",
  "[role='menubar']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='radio']",
  "[role='radiogroup']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='scrollbar']",
  "[role='combobox']",
  "[role='tree']",
  "[role='treeitem']",
  "[role='grid']",
  "[role='gridcell']",
  "[role='textbox']"
].join(", ");

/** Interactive elements whose own Enter or Space action must not be taken. */
const interactiveSelector = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[contenteditable='true']",
  "[role='button']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='link']",
  "[tabindex]:not([tabindex='-1'])"
].join(", ");

/**
 * The element a key was pressed on. A window listener sees a key pressed in a
 * shadow root as coming from the shadow host, so this reads the composed path.
 */
function resolveKeyTarget(event: Event): EventTarget | null {
  return event.composedPath?.()[0] ?? event.target;
}

/** The nearest element matching the selector, across shadow roots. */
function closestAcross(target: EventTarget | null, selector: string) {
  let element = target instanceof Element ? target : null;
  while (element) {
    const match = element.closest(selector);
    if (match) return match;
    const root = element.getRootNode();
    element = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

/** Whether the node holds the element, across shadow roots. */
function containsAcross(node: Element, element: Element) {
  for (let current: Element | null = element; current;) {
    if (node.contains(current)) return true;
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

/**
 * Whether the focused element uses the arrow, Enter and Space keys itself,
 * such as a text field, an editable element (contenteditable in any editing
 * mode, or inside one), a select or a menu, so the list leaves them alone. A
 * plain button or link, such as the tab that opened the list, does not.
 */
function isKeyedControl(target: EventTarget | null) {
  if (isTextElement(target)) return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return !!closestAcross(target, keyedControlSelector);
}

/**
 * Whether the key comes from a control inside the list other than the
 * highlighted item, such as a task's checkbox, whose Enter and Space act on
 * that control.
 */
function isOtherControlInList(
  entry: ItemNavigationEntry,
  target: EventTarget | null,
  highlighted: HTMLElement
) {
  const control = closestAcross(target, interactiveSelector);
  return (
    !!control &&
    control !== entry.node &&
    containsAcross(entry.node, control) &&
    !control.contains(highlighted)
  );
}

/**
 * Blurs a control left focused inside the list, such as another item's
 * checkbox, once the highlight moves to an item that does not hold it, so
 * Enter and Space act on the highlighted item and not on that control.
 */
function releaseStaleFocus(entry: ItemNavigationEntry, highlighted: HTMLElement) {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    entry.node.contains(active) &&
    !highlighted.contains(active)
  )
    active.blur();
}

function hideHighlight(entry: ItemNavigationEntry) {
  if (!entry.isShown) return;
  entry.isShown = false;
  paintHighlight(entry);
}

function moveHighlight(
  entry: ItemNavigationEntry,
  event: KeyboardEvent,
  key: Parameters<typeof resolveItemNavigationIndex>[2]
) {
  const items = resolveItems(entry);
  const currentIndex = items.findIndex(
    (item) => resolveItemKey(item) === entry.highlightedKey
  );
  const nextIndex = resolveItemNavigationIndex(
    items.map((item) => item.getBoundingClientRect()),
    currentIndex < 0 ? undefined : currentIndex,
    key
  );
  if (nextIndex === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  const next = items[nextIndex];
  if (event.shiftKey && entry.config.onExtend) {
    const isNewRange =
      entry.anchorKey === undefined ||
      !items.some((item) => resolveItemKey(item) === entry.anchorKey);
    if (isNewRange)
      entry.anchorKey = resolveItemKey(items[Math.max(0, currentIndex)]);
    const anchorIndex = items.findIndex(
      (item) => resolveItemKey(item) === entry.anchorKey
    );
    entry.config.onExtend(
      resolveItemRange(anchorIndex, nextIndex).map((index) => items[index]),
      isNewRange,
      items[anchorIndex]
    );
  } else {
    entry.anchorKey = undefined;
  }
  entry.highlightedKey = resolveItemKey(next);
  entry.isShown = true;
  for (const other of entries) if (other !== entry) hideHighlight(other);
  paintHighlight(entry);
  releaseStaleFocus(entry, next);
  next.scrollIntoView({ block: "nearest", inline: "nearest" });
  scrollBelowStickyTitles(next);
}

function resolveHighlighted(entry: ItemNavigationEntry) {
  if (!entry.isShown || entry.highlightedKey === undefined) return undefined;
  return resolveItems(entry).find(
    (item) => resolveItemKey(item) === entry.highlightedKey
  );
}

/** Uses rounded client metrics to locate scrollbar gutters, retaining the fractional clip edges. */
function scrollportEdges(
  start: number,
  size: number,
  startBorder: string,
  endBorder: string,
  clientStart: number,
  clientSize: number
) {
  const firstBorder = parseFloat(startBorder) || 0;
  const lastBorder = parseFloat(endBorder) || 0;
  const paddingSize = size - firstBorder - lastBorder;
  const startGutter = Math.max(0, clientStart - Math.round(firstBorder));
  const endGutter = Math.max(
    0,
    Math.round(paddingSize) - clientSize - startGutter
  );
  return [
    start + firstBorder + startGutter,
    start + size - lastBorder - endGutter
  ];
}

/** A list can sit under several titles, such as a board inside a collection. */
function* stickyTitles(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    for (const child of parent.children) {
      if (child.matches(stickyTitleSelector)) yield child;
    }
    if (parent === document.body) break;
  }
}

/** Adjust the title's own scrollport after native nearest scrolling reveals the item. */
function scrollBelowStickyTitles(element: HTMLElement) {
  for (const title of stickyTitles(element)) {
    const box = title.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const item = element.getBoundingClientRect();
    if (item.top >= box.bottom || item.left >= box.right || item.right <= box.left) {
      continue;
    }
    let scrollport = title.parentElement;
    while (scrollport && scrollport !== document.body) {
      if (/auto|scroll|hidden/.test(getComputedStyle(scrollport).overflowY)) break;
      scrollport = scrollport.parentElement;
    }
    if (!scrollport || scrollport === document.body || scrollport.scrollTop <= 0) {
      continue;
    }
    const port = scrollport.getBoundingClientRect();
    const portStyle = getComputedStyle(scrollport);
    const [portTop] = scrollportEdges(
      port.top,
      port.height,
      portStyle.borderTopWidth,
      portStyle.borderBottomWidth,
      scrollport.clientTop,
      scrollport.clientHeight
    );
    const stickyTop = parseFloat(getComputedStyle(title).top) || 0;
    const titleBottom = Math.max(box.bottom, portTop + stickyTop + box.height);
    scrollport.scrollTop -= Math.ceil(titleBottom - item.top);
  }
}

/** Whether any part of an element is in view, not scrolled or clipped away. */
function isInView(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  let { top, left } = rect;
  let bottom = Math.min(top + rect.height, window.innerHeight);
  let right = Math.min(left + rect.width, window.innerWidth);
  top = Math.max(top, 0);
  left = Math.max(left, 0);
  for (
    let parent = element.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    const clipsX = /auto|scroll|hidden|clip/.test(style.overflowX);
    const clipsY = /auto|scroll|hidden|clip/.test(style.overflowY);
    if (!clipsX && !clipsY) continue;
    const clip = parent.getBoundingClientRect();
    if (clipsY) {
      const [start, end] = scrollportEdges(
        clip.top,
        clip.height,
        style.borderTopWidth,
        style.borderBottomWidth,
        parent.clientTop,
        parent.clientHeight
      );
      top = Math.max(top, start);
      bottom = Math.min(bottom, end);
    }
    if (clipsX) {
      const [start, end] = scrollportEdges(
        clip.left,
        clip.width,
        style.borderLeftWidth,
        style.borderRightWidth,
        parent.clientLeft,
        parent.clientWidth
      );
      left = Math.max(left, start);
      right = Math.min(right, end);
    }
  }
  const titleBoxes = Array.from(stickyTitles(element), (title) =>
    title.getBoundingClientRect()
  ).sort((first, second) => first.top - second.top);
  for (const title of titleBoxes) {
    if (title.left <= left && title.right >= right && title.top <= top) {
      top = Math.max(top, title.bottom);
    }
  }
  return bottom > top && right > left;
}

/**
 * The highlight the user can see in the active list, for listeners that run
 * keys on it. It remains a target while another scroll area takes the arrow
 * keys, but not once it is scrolled out of view. Lists behind a dialog or
 * otherwise unreachable are excluded.
 */
export function resolveHighlightedItem(): HTMLElement | undefined {
  const entry = resolveActiveEntry();
  const highlighted = entry && resolveHighlighted(entry);
  return highlighted && isInView(highlighted) ? highlighted : undefined;
}

/** Whether an element sits in an item the arrow keys can highlight. */
export function isInNavigableItem(element: Element) {
  return entries.some(
    ({ node, config }) =>
      node.contains(element) && !!element.closest(config.itemSelector)
  );
}

function claimKey(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Escape clears the list's selection first, then the highlight. The key goes
 * on as normal when the highlighted item has left the list, or is out of view
 * while another scroll area holds the keys.
 */
function handleEscape(entry: ItemNavigationEntry, event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (entry.config.hasSelection?.()) {
    entry.anchorKey = undefined;
    return;
  }
  if (!entry.isShown) return;
  const highlighted = resolveHighlighted(entry);
  const isTaken =
    !!highlighted && (!isNavigationSuppressed() || isInView(highlighted));
  clearHighlight(entry);
  if (isTaken) claimKey(event);
}

function isPlainSpace(event: KeyboardEvent) {
  return (
    event.key === " " &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    areElementSingleKeysEnabled()
  );
}

/**
 * The menu keys, Enter and Space, which act on the highlighted item. "." and
 * Space are single-key shortcuts: while those are off they are not claimed
 * and go on as normal. ContextMenu, Shift+F10 and Enter stay on.
 */
function handleItemKey(entry: ItemNavigationEntry, event: KeyboardEvent) {
  const highlighted = resolveHighlighted(entry);
  if (
    !highlighted ||
    isOtherControlInList(entry, resolveKeyTarget(event), highlighted)
  )
    return;
  const { onOpen, onToggle } = entry.config;
  if (isMenuKey(event)) {
    claimKey(event);
    highlighted.dispatchEvent(new CustomEvent(itemMenuEvent));
  } else if (event.key === "Enter" && !event.shiftKey && onOpen) {
    claimKey(event);
    hideHighlight(entry);
    onOpen(highlighted, event);
  } else if (isPlainSpace(event) && onToggle) {
    claimKey(event);
    entry.anchorKey = undefined;
    onToggle(highlighted);
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Tab") {
    for (const entry of entries) hideHighlight(entry);
    return;
  }
  if (event.defaultPrevented || event.altKey) return;
  if (isKeyedControl(resolveKeyTarget(event)) || hasOpenPopover()) return;
  if (isNavigationSuppressed() && event.key !== "Escape") return;
  const entry = resolveActiveEntry();
  if (!entry) return;
  if (isItemNavigationKey(event.key)) {
    if (!event.metaKey && !event.ctrlKey)
      moveHighlight(entry, event, event.key);
  } else if (event.key === "Escape") {
    handleEscape(entry, event);
  } else {
    handleItemKey(entry, event);
  }
}

function isScrollable(element: Element) {
  const style = getComputedStyle(element);
  return (
    /(auto|scroll)/.test(style.overflowY) &&
    element.scrollHeight > element.clientHeight + 1
  );
}

/**
 * Returns the nearest scrolling area around a pointer target that holds no
 * list, so arrow keys keep scrolling it after a click inside.
 */
function resolveOtherScrollArea(target: Node) {
  let element = target instanceof Element ? target : target.parentElement;
  while (element && element !== document.body) {
    const holdsList = entries.some((entry) => element!.contains(entry.node));
    if (holdsList) return undefined;
    if (isScrollable(element)) return element;
    element = element.parentElement;
  }
  return undefined;
}

/**
 * Whether a pointer pressed a control outside every list and every popover,
 * such as a toolbar button or checkbox, whose own Enter and Space then win
 * over the highlighted item until the next arrow.
 */
function isOutsideControl(target: Node) {
  const element = target instanceof Element ? target : target.parentElement;
  return (
    !!element?.closest(interactiveSelector) && !element.closest(".popover")
  );
}

function onPointerDown(event: PointerEvent) {
  if (!(event.target instanceof Node)) return;
  const target = event.target;
  const entry = entries.find((candidate) => candidate.node.contains(target));
  if (!entry) {
    if (isOutsideControl(target))
      for (const other of entries) hideHighlight(other);
    const area = resolveOtherScrollArea(target);
    if (area) {
      suppressedBy = area;
      suppressedAt = location.href;
    }
    return;
  }
  suppressedBy = undefined;
  lastInteracted = entry;
  for (const other of entries) if (other !== entry) hideHighlight(other);
  clearHighlight(entry);
}

/**
 * Hides the other lists' highlights when a newly shown list takes the keys,
 * which it does unless the list last clicked in can still take them, so the
 * visible highlight is always the one the keys act on.
 */
function hideHighlightsOnHandoff(entry: ItemNavigationEntry) {
  const layer = resolveFrontLayer();
  if (!isReachable(entry, layer)) return;
  if (lastInteracted && isReachable(lastInteracted, layer)) return;
  for (const other of entries) if (other !== entry) hideHighlight(other);
}

function startListening() {
  if (isListening) return;
  isListening = true;
  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("pointerdown", onPointerDown, true);
}

function stopListening() {
  if (!isListening || entries.length > 0) return;
  isListening = false;
  window.removeEventListener("keydown", onKeydown, true);
  window.removeEventListener("pointerdown", onPointerDown, true);
}

/**
 * Moves a keyboard highlight between the items of a list or grid with the
 * plain arrow keys. Left and Right move within a row, Up and Down across rows.
 * Enter opens the highlighted item and hides the highlight until the next
 * arrow, which resumes from that item. Space toggles its selection, Shift+arrows
 * extend the selection, and the period, ContextMenu or Shift+F10 key dispatches
 * `itemmenu` on the item so it can open its menu. Escape clears the highlight
 * once no selection is left. Only the list the user last clicked in, or else
 * the most recently mounted visible list, responds; lists behind a modal or
 * dialog or inside an inert or hidden layer do not. Keys from a text field or
 * a control that uses them itself (a select, menu, listbox or slider) are
 * left alone, and Enter, Space and the menu keys from another control inside
 * the list act on that control. Tab, or a click on a control outside the
 * lists, hides the highlight, so Enter and Space reach that control; the next
 * arrow brings it back. Only one list shows a highlight at a time.
 * A click inside another scrolling area keeps the arrow keys for that area
 * until a list is clicked or mounted, the area closes, or the URL changes.
 */
export function itemNavigation(
  node: HTMLElement,
  config: ItemNavigationConfig
) {
  const entry: ItemNavigationEntry = {
    node,
    config,
    highlightedKey: undefined,
    isShown: false,
    anchorKey: undefined,
    observer: new MutationObserver(() => {
      if (entry.isShown) paintHighlight(entry);
    })
  };
  entry.observer.observe(node, { childList: true, subtree: true });
  entries.push(entry);
  suppressedBy = undefined;
  hideHighlightsOnHandoff(entry);
  startListening();
  return {
    update(nextConfig: ItemNavigationConfig) {
      entry.config = nextConfig;
    },
    destroy() {
      entry.observer.disconnect();
      clearHighlight(entry);
      entries.splice(entries.indexOf(entry), 1);
      if (lastInteracted === entry) lastInteracted = undefined;
      stopListening();
    }
  };
}
