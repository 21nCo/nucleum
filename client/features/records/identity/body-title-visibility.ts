import { derived, writable } from "svelte/store";

/** Height of the top bar the body title scrolls under. */
const TOP_BAR_PX = 48;

/**
 * Whether each open resource's title in the page body is in view, by pane and
 * record (see `bodyTitleKey`), so one record open in two panes is tracked per
 * pane. A resource with no body title has no entry. The top bar shows its own
 * title and identity only while the body one is out of view.
 */
const visibility = writable<Map<string, boolean>>(new Map());

/** The mounted block holding each body title, by the same key. */
const elements = new Map<string, HTMLElement>();

function setBodyTitleInView(id: string, isInView: boolean | undefined) {
  visibility.update((map) => {
    if (map.get(id) === isInView) return map;
    const next = new Map(map);
    if (isInView === undefined) next.delete(id);
    else next.set(id, isInView);
    return next;
  });
}

/** The key of a record's body title in one pane. */
export function bodyTitleKey(paneId: string, recordId: string) {
  return `${paneId}|${recordId}`;
}

/** True while the body title under `key` (see `bodyTitleKey`) is on screen. */
export function bodyTitleInView(key: string) {
  return derived(visibility, (map) => map.get(key) === true);
}

/**
 * Focuses the title field of the body title under `key` and selects its
 * text, to rename it. Returns false when no such field is mounted, such as
 * for a read-only title.
 */
export function focusBodyTitle(key: string): boolean {
  const field = elements
    .get(key)
    ?.querySelector<HTMLElement>('[contenteditable]:not([contenteditable="false"])');
  if (!field) return false;
  field.focus();
  field.ownerDocument.getSelection()?.selectAllChildren(field);
  return true;
}

/**
 * Svelte action on the block holding a body title (and the identity above
 * it): reports whether any of it is still on screen below the top bar, under
 * its `bodyTitleKey`.
 */
export function observeBodyTitle(element: HTMLElement, id: string) {
  let current = id;
  const forget = () => {
    if (elements.get(current) === element) elements.delete(current);
  };
  elements.set(current, element);
  setBodyTitleInView(current, true);
  const observer = new IntersectionObserver(
    ([entry]) => setBodyTitleInView(current, entry?.isIntersecting ?? false),
    { rootMargin: `-${TOP_BAR_PX}px 0px 0px 0px` }
  );
  observer.observe(element);
  return {
    update(next: string) {
      if (next === current) return;
      forget();
      setBodyTitleInView(current, undefined);
      current = next;
      elements.set(current, element);
      setBodyTitleInView(current, true);
    },
    destroy() {
      observer.disconnect();
      forget();
      setBodyTitleInView(current, undefined);
    }
  };
}
