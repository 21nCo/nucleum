import type { Snippet } from "svelte";
import { getContext, setContext } from "svelte";
import { derived, get, readable, writable, type Readable } from "svelte/store";
import { AccessMode } from "@nucleum/datafn/resource.type";

/** Content layer a context-zone registration belongs to. */
export type ContextZonePane = {
  id: string;
  layer: number;
};

/**
 * Views a context-zone entry can switch between, in display order, with the
 * active view and a way to select another one.
 */
export type ContextZoneViews = {
  values: string[];
  active: string | undefined;
  select: (value: string) => void;
};

/** Values a registration supplies to the top bar context zone. */
export type ContextZoneRegistration = {
  content: Snippet;
  /** Views the keyboard can move between while this entry shows. */
  views?: ContextZoneViews;
  /**
   * Views the keyboard moves between while this entry shows, used only when
   * no page switcher on its pane registers views, such as a space layout
   * below the tabs of a resource shown inside the space.
   */
  fallbackViews?: ContextZoneViews;
  /**
   * Background class of the context tab while this entry shows, matching the
   * page or pane below, such as "bg-bgs2". Defaults to the page background.
   */
  surface?: string;
  /** Replaces the page identity's title, such as an editable title. */
  title?: Snippet;
  /**
   * Hides the page identity's title, such as while the page shows its own
   * title in the body.
   */
  isTitleHidden?: boolean;
  /**
   * Shows after the pane's own entry instead of replacing it, such as an item
   * opened inside a space: the top bar keeps the host's title and controls
   * and adds this entry's title and controls after them.
   */
  isNested?: boolean;
  /**
   * Compact title shown on its own row above a nested entry's title, such as
   * a space's name above the item opened inside it.
   */
  hostTitle?: Snippet;
  /**
   * Shown on a small row above the title, after any host title, such as an
   * objective's parents.
   */
  aboveTitle?: Snippet;
  /**
   * Steps back from a nested entry shown after this one, such as from an
   * item opened inside a space; the top bar shows its back button for it.
   */
  onNestedBack?: () => void;
  /**
   * Leaves the page's edit mode; while set, the top bar shows a close edit
   * mode button at the end of the context zone.
   */
  onCloseEditMode?: () => void;
};

/** Background class of the context tab when no entry declares one. */
export const DEFAULT_CONTEXT_ZONE_SURFACE = "bg-bgs1";

/**
 * Background class of the context tab over a tinted page (one shade up from
 * the default). The shell deepens a frame that shares the page palette
 * while a tab with this surface is open.
 */
export const TINTED_CONTEXT_ZONE_SURFACE = "bg-bgs2";

/** One registered context-zone entry. */
export type ContextZoneEntry = ContextZoneRegistration & {
  key: number;
  pane: ContextZonePane;
};

/** Base page pane used when content is not inside a layer scope. */
export const BASE_CONTEXT_ZONE_PANE: ContextZonePane = { id: "base", layer: 0 };

/** Layer order of the panes the shell renders. */
export const ContextZoneLayer = {
  BASE: 0,
  BESIDE_BASE: 1,
  PAGE: 2,
  BESIDE_PAGE: 3,
  OVERLAY: 4
} as const;

const PANE_CONTEXT_KEY = Symbol("context-zone-pane");
const entries = writable<ContextZoneEntry[]>([]);
const viewSources = writable<
  { key: number; pane: ContextZonePane; source: { views?: ContextZoneViews } }[]
>([]);
const subViewSources = writable<ContextZoneSubViewSource[]>([]);
const panes = writable<{ key: number; pane: ContextZonePane }[]>([]);
const activePaneId = writable<string | undefined>(undefined);
const visibleLayers = writable<ReadonlySet<number> | undefined>(undefined);
const hostCount = writable(0);
const entryWidth = writable<number | undefined>(undefined);
let nextKey = 0;
let lastSubViewUse = 0;

function markSubViewsUsed(key: number) {
  lastSubViewUse += 1;
  const usedAt = lastSubViewUse;
  subViewSources.update((list) =>
    list.map((item) => (item.key === key ? { ...item, usedAt } : item))
  );
}

/**
 * Picks the entry shown in the context zone: the newest entry of the pane the
 * user worked in last, otherwise the newest entry of the topmost pane. Entries
 * of layers outside `visible`, such as a base page covered by a resource page,
 * are ignored.
 */
export function resolveContextZoneEntry<
  T extends { key: number; pane: ContextZonePane }
>(
  entries: T[],
  activePane: string | undefined,
  visible?: ReadonlySet<number>
): T | undefined {
  const list = visible
    ? entries.filter((item) => visible.has(item.pane.layer))
    : entries;
  if (list.length === 0) return undefined;
  const newest = (items: T[]) =>
    items.reduce(
      (latest, item) => (item.key > latest.key ? item : latest),
      items[0]
    );
  const fromActive = activePane
    ? list.filter((item) => item.pane.id === activePane)
    : [];
  if (fromActive.length > 0) return newest(fromActive);
  const topLayer = Math.max(...list.map((item) => item.pane.layer));
  return newest(list.filter((item) => item.pane.layer === topLayer));
}

/**
 * The entry a nested entry shows after: the newest earlier entry of its pane
 * that is not nested itself.
 */
export function resolveContextZoneHostEntry<
  T extends { key: number; pane: ContextZonePane; isNested?: boolean }
>(entries: T[], shown: T | undefined): T | undefined {
  if (!shown?.isNested) return undefined;
  return entries
    .filter(
      (item) =>
        item.pane.id === shown.pane.id &&
        item.key < shown.key &&
        !item.isNested
    )
    .reduce<T | undefined>(
      (latest, item) => (!latest || item.key > latest.key ? item : latest),
      undefined
    );
}

/** Returns the value after `current` in `values`, wrapping to the first. */
export function nextCycleValue<T>(values: T[], current: T | undefined) {
  return stepCycleValue(values, current, 1);
}

/**
 * Returns the value `delta` places from `current` in `values`, wrapping at
 * both ends. Without a current value, a forward step returns the first value
 * and a backward step the last.
 */
export function stepCycleValue<T>(
  values: T[],
  current: T | undefined,
  delta: number
) {
  if (values.length === 0) return undefined;
  const index = current === undefined ? -1 : values.indexOf(current);
  if (index === -1) return delta >= 0 ? values[0] : values.at(-1);
  const length = values.length;
  return values[(((index + delta) % length) + length) % length];
}

/**
 * Picks the pane the context zone describes: the visible mounted pane the user
 * worked in last, otherwise the pane of the entry the zone would show,
 * otherwise the newest pane of the topmost visible layer.
 */
export function resolveContextZonePane(
  registered: { key: number; pane: ContextZonePane }[],
  mounted: { key: number; pane: ContextZonePane }[],
  activePane: string | undefined,
  visible?: ReadonlySet<number>
): ContextZonePane | undefined {
  const active = activePane
    ? mounted.find(
        (item) =>
          item.pane.id === activePane &&
          (!visible || visible.has(item.pane.layer))
      )
    : undefined;
  return (
    active?.pane ??
    resolveContextZoneEntry(registered, activePane, visible)?.pane ??
    resolveContextZoneEntry(mounted, activePane, visible)?.pane
  );
}

/**
 * Picks the entry shown for `pane`: its newest entry, or nothing when the
 * pane registered none. Without a pane it falls back to
 * `resolveContextZoneEntry`.
 */
export function resolveContextZonePaneEntry<
  T extends { key: number; pane: ContextZonePane }
>(
  registered: T[],
  pane: ContextZonePane | undefined,
  activePane: string | undefined,
  visible?: ReadonlySet<number>
): T | undefined {
  if (!pane) return resolveContextZoneEntry(registered, activePane, visible);
  return resolveContextZoneEntry(
    registered.filter((item) => item.pane.id === pane.id),
    pane.id,
    visible
  );
}

/**
 * Picks the views the keyboard moves between: the shown entry's views,
 * otherwise the views of the newest page switcher registered for the shown
 * pane, such as a switcher in a side panel, otherwise the shown entry's
 * fallback views. Switchers on layers outside `visible`, such as a page under
 * a full-screen overlay, never count, also when no pane is shown.
 */
export function resolveContextZoneViews(
  entry:
    { views?: ContextZoneViews; fallbackViews?: ContextZoneViews } | undefined,
  sources: {
    key: number;
    pane: ContextZonePane;
    source: { views?: ContextZoneViews };
  }[],
  pane: ContextZonePane | undefined,
  visible?: ReadonlySet<number>
): ContextZoneViews | undefined {
  if (entry?.views) return entry.views;
  const candidates = sources.filter(
    (item) =>
      item.source.views &&
      (!visible || visible.has(item.pane.layer)) &&
      (!pane || item.pane.id === pane.id)
  );
  let newest: (typeof candidates)[number] | undefined;
  for (const item of candidates) {
    if (!newest || item.key > newest.key) newest = item;
  }
  return newest?.source.views ?? entry?.fallbackViews;
}

/**
 * Direction of an in-page switcher: horizontal switchers (view modes,
 * calendar scale) step with Option+Shift+Left/Right, vertical lists (settings
 * list, side navs) with Option+Up/Down.
 */
export type ContextZoneSwitcherAxis = "horizontal" | "vertical";

/** Where an in-page switcher lives and which keys step it. */
export type ContextZoneSubViewOptions = {
  axis?: ContextZoneSwitcherAxis;
  /** The switcher is inside a modal, so it steps only while a modal is in front. */
  isInModal?: boolean;
  /**
   * An element of the switcher, so the keyboard can tell whether the layer
   * that holds it is in front (see `ContextZoneSubViewQuery.isOnFront`).
   */
  element?: () => Element | null | undefined;
};

/** One in-page sub switcher registered for keyboard stepping. */
export type ContextZoneSubViewSource = {
  key: number;
  pane: ContextZonePane;
  source: { views?: ContextZoneViews };
  usedAt: number;
} & ContextZoneSubViewOptions;

/** Which switchers the keyboard is looking for. */
export type ContextZoneSubViewQuery = {
  axis?: ContextZoneSwitcherAxis;
  /** A modal is in front, so only switchers inside a modal count. */
  isModalOpen?: boolean;
  /**
   * While a modal is in front, a switcher inside a modal counts only when it
   * has an element this accepts, such as one inside the front modal with no
   * other layer over it.
   */
  isOnFront?: (element: Element) => boolean;
};

/** Handle returned when a page registers an in-page sub switcher. */
export type ContextZoneSubViewRegistration = {
  /** Marks the switcher as the one the keyboard steps next. */
  touch: () => void;
  /** Removes the switcher. */
  release: () => void;
};

/**
 * Picks the in-page sub switcher the keyboard steps: among the switchers of
 * the shown pane that have views, the one used most recently (picked by the
 * keyboard or by the user in the switcher), otherwise the newest registered.
 * Switchers on layers outside `visible`, such as a page under a full-screen
 * overlay, never count, also when no pane is shown. Only switchers on the
 * query's axis (horizontal by default) count; while a modal is in front only
 * switchers inside a modal count (and only those the query's `isOnFront`
 * accepts, when it has one), otherwise only switchers outside one.
 */
export function resolveContextZoneSubViewSource(
  sources: ContextZoneSubViewSource[],
  pane: ContextZonePane | undefined,
  visible?: ReadonlySet<number>,
  query: ContextZoneSubViewQuery = {}
): ContextZoneSubViewSource | undefined {
  const axis = query.axis ?? "horizontal";
  const candidates = sources.filter((item) => {
    if (!item.source.views || (item.axis ?? "horizontal") !== axis)
      return false;
    if (query.isModalOpen) {
      if (!item.isInModal) return false;
      if (!query.isOnFront) return true;
      const element = item.element?.();
      return !!element && query.isOnFront(element);
    }
    return (
      !item.isInModal &&
      (!visible || visible.has(item.pane.layer)) &&
      (!pane || item.pane.id === pane.id)
    );
  });
  if (candidates.length === 0) return undefined;
  return candidates
    .slice(1)
    .reduce(
      (latest, item) =>
        item.usedAt > latest.usedAt ||
        (item.usedAt === latest.usedAt && item.key > latest.key)
          ? item
          : latest,
      candidates[0]
    );
}

/** Mounted panes on visible layers, one per pane id, in mount order. */
export function resolveVisiblePanes(
  mounted: { key: number; pane: ContextZonePane }[],
  visible?: ReadonlySet<number>
): ContextZonePane[] {
  const seen = new Set<string>();
  return mounted
    .filter((item) => !visible || visible.has(item.pane.layer))
    .filter((item) => {
      if (seen.has(item.pane.id)) return false;
      seen.add(item.pane.id);
      return true;
    })
    .map((item) => item.pane);
}

const pane = derived(
  [entries, panes, activePaneId, visibleLayers],
  ([list, mounted, paneId, visible]) =>
    resolveContextZonePane(list, mounted, paneId, visible)
);

const active = derived(
  [entries, pane, activePaneId, visibleLayers],
  ([list, shown, paneId, visible]) =>
    resolveContextZonePaneEntry(list, shown, paneId, visible)
);

/** The host entry a nested shown entry sits after, such as its space. */
const nestHost = derived([entries, active], ([list, shown]) =>
  resolveContextZoneHostEntry(list, shown)
);

/**
 * Shell-owned registry for the top bar context zone. Pages and resources
 * register a snippet for the pane they render in; the top bar renders the
 * entry of the pane the user is working in.
 */
export const contextZone = {
  entries: { subscribe: entries.subscribe },
  activePaneId: { subscribe: activePaneId.subscribe },
  /** Layers the user can see; undefined means every layer counts. */
  visibleLayers: { subscribe: visibleLayers.subscribe },
  isHosted: derived(hostCount, (count) => count > 0),
  /**
   * Width, in pixels, the top bar can give the shown entry's controls without
   * scrolling; undefined until a top bar measures it.
   */
  entryWidth: { subscribe: entryWidth.subscribe },
  /** Records the width the top bar can give the shown entry's controls. */
  setEntryWidth(width: number | undefined) {
    if (get(entryWidth) !== width) entryWidth.set(width);
  },
  /** Entry shown in the zone: the newest entry of the described pane. */
  active,
  /** Entry the shown entry nests after, when the shown entry is nested. */
  nestHost,
  /** Pane whose page the context zone describes. */
  pane,
  /** Mounted panes on visible layers, in mount order, one per pane id. */
  visiblePanes: derived([panes, visibleLayers], ([list, visible]) =>
    resolveVisiblePanes(list, visible)
  ),
  /** Marks a top bar as hosting the zone; returns its release function. */
  host() {
    hostCount.update((count) => count + 1);
    return () => hostCount.update((count) => Math.max(0, count - 1));
  },
  /** Registers content for a pane; returns its unregister function. */
  register(pane: ContextZonePane, registration: ContextZoneRegistration) {
    const key = ++nextKey;
    const entry: ContextZoneEntry = Object.defineProperties(
      { key, pane } as ContextZoneEntry,
      {
        content: { get: () => registration.content, enumerable: true },
        views: { get: () => registration.views, enumerable: true },
        fallbackViews: {
          get: () => registration.fallbackViews,
          enumerable: true
        },
        surface: { get: () => registration.surface, enumerable: true },
        title: { get: () => registration.title, enumerable: true },
        isTitleHidden: {
          get: () => registration.isTitleHidden,
          enumerable: true
        },
        isNested: { get: () => registration.isNested, enumerable: true },
        hostTitle: { get: () => registration.hostTitle, enumerable: true },
        aboveTitle: { get: () => registration.aboveTitle, enumerable: true },
        onNestedBack: {
          get: () => registration.onNestedBack,
          enumerable: true
        },
        onCloseEditMode: {
          get: () => registration.onCloseEditMode,
          enumerable: true
        }
      }
    );
    entries.update((list) => [...list, entry]);
    return () => entries.update((list) => list.filter((x) => x.key !== key));
  },
  /**
   * Registers views of a page switcher shown outside the context zone, such
   * as in a side panel, so the keyboard can move between them while the
   * shown entry has no views of its own; returns its unregister function.
   */
  registerViews(pane: ContextZonePane, source: { views?: ContextZoneViews }) {
    const key = ++nextKey;
    viewSources.update((list) => [...list, { key, pane, source }]);
    return () =>
      viewSources.update((list) => list.filter((x) => x.key !== key));
  },
  /**
   * Registers an in-page sub switcher, such as the bird view mode or the
   * calendar scale, that Option+Shift+Arrow steps through. Call `touch` when
   * the user picks a view in it, so the keyboard follows that switcher.
   */
  registerSubViews(
    pane: ContextZonePane,
    source: { views?: ContextZoneViews },
    options: ContextZoneSubViewOptions = {}
  ): ContextZoneSubViewRegistration {
    const key = ++nextKey;
    subViewSources.update((list) => [
      ...list,
      { key, pane, source, usedAt: 0, ...options }
    ]);
    return {
      touch: () => markSubViewsUsed(key),
      release: () =>
        subViewSources.update((list) => list.filter((x) => x.key !== key))
    };
  },
  /** Sub switcher views the keyboard steps in the pane the zone describes. */
  resolveSubViews(query: ContextZoneSubViewQuery = {}) {
    return resolveContextZoneSubViewSource(
      get(subViewSources),
      get(contextZone.pane),
      get(visibleLayers),
      query
    )?.source.views;
  },
  /**
   * Moves the in-page sub switcher `delta` views along, wrapping at both
   * ends; returns whether a view was selected.
   */
  stepSub(delta: number, query: ContextZoneSubViewQuery = {}) {
    const source = resolveContextZoneSubViewSource(
      get(subViewSources),
      get(contextZone.pane),
      get(visibleLayers),
      query
    );
    const views = source?.source.views;
    if (!source || !views) return false;
    const next = stepCycleValue(views.values, views.active, delta);
    if (next === undefined || next === views.active) return false;
    markSubViewsUsed(source.key);
    views.select(next);
    return true;
  },
  /** Records a mounted pane; returns its release function. */
  registerPane(pane: ContextZonePane) {
    const key = ++nextKey;
    panes.update((list) => [...list, { key, pane }]);
    return () => panes.update((list) => list.filter((x) => x.key !== key));
  },
  /**
   * Sets the layers the user can see; entries of other layers stay hidden.
   * Undefined shows every layer.
   */
  setVisibleLayers(layers: number[] | undefined) {
    const current = get(visibleLayers);
    if (
      current?.size === layers?.length &&
      (layers ?? []).every((layer) => current?.has(layer))
    )
      return;
    visibleLayers.set(layers ? new Set(layers) : undefined);
  },
  /** Records the pane the user last pointed at or focused. */
  activatePane(paneId: string) {
    if (get(activePaneId) !== paneId) activePaneId.set(paneId);
  },
  /** Clears the active pane when that pane leaves the screen. */
  releasePane(paneId: string) {
    if (get(activePaneId) === paneId) activePaneId.set(undefined);
  },
  /** Views the keyboard moves between in the pane the zone describes. */
  resolveViews() {
    return resolveContextZoneViews(
      get(contextZone.active),
      get(viewSources),
      get(contextZone.pane),
      get(visibleLayers)
    );
  },
  /**
   * Selects the next view of the shown page, wrapping to the first. Page
   * switchers on covered layers never count (see `resolveContextZoneViews`);
   * key and command callers go through `stepContextView`, which also skips
   * the keys while a modal, dialog, popover or `aria-modal` layer is in front.
   */
  cycle() {
    contextZone.step(1);
  },
  /**
   * Moves the shown page `delta` views along (the shown entry's views, else
   * the newest page switcher on the shown pane, else the shown entry's
   * fallback views), wrapping at both ends;
   * returns whether a view was selected.
   */
  step(delta: number) {
    const views = contextZone.resolveViews();
    if (!views) return false;
    const next = stepCycleValue(views.values, views.active, delta);
    if (next === undefined || next === views.active) return false;
    views.select(next);
    return true;
  },
  /**
   * Selects the view at `index` (zero based) of the shown page (the shown
   * entry's views, else the newest page switcher on the shown pane, else the
   * shown entry's fallback views); returns
   * whether a view was selected.
   */
  selectAt(index: number) {
    const views = contextZone.resolveViews();
    const value = views?.values[index];
    if (!views || value === undefined) return false;
    if (value !== views.active) views.select(value);
    return true;
  }
};

/** Declares the pane for context-zone registrations below this component. */
export function setContextZonePane(pane: ContextZonePane) {
  setContext(PANE_CONTEXT_KEY, pane);
}

/** Reads the pane for a registration, defaulting to the base page. */
export function getContextZonePane(): ContextZonePane {
  return (
    getContext<ContextZonePane | undefined>(PANE_CONTEXT_KEY) ??
    BASE_CONTEXT_ZONE_PANE
  );
}

/**
 * Whether the content layer around the caller is visible: false while another
 * layer covers it, such as a page over the base page or a full-screen overlay
 * over both, or while `isCovered`, for a cover drawn over every layer such as
 * a full-screen sheet. Content outside a layer scope, such as a modal, counts
 * as visible.
 */
export function resolveContextZonePaneVisibility(
  isCovered: Readable<boolean> = readable(false)
): Readable<boolean> {
  const pane = getContext<ContextZonePane | undefined>(PANE_CONTEXT_KEY);
  if (!pane) return readable(true);
  return derived(
    [visibleLayers, isCovered],
    ([visible, covered]) => !covered && (!visible || visible.has(pane.layer))
  );
}

const contextZoneAccessModes = new Set<string>([
  AccessMode.PAGE,
  AccessMode.BESIDE_BASE,
  AccessMode.BESIDE_PAGE
]);

/**
 * Whether a resource opened with this access mode shows its view tabs in the
 * top bar context zone instead of its own floating bar.
 */
export function isContextZoneAccessMode(accessMode: string | undefined) {
  return !!accessMode && contextZoneAccessModes.has(accessMode);
}

/**
 * Whether a resource view shows its title, view tabs and actions in the top
 * bar context zone instead of its page body and floating bar: a top bar hosts
 * the zone at full width, and the resource is open as a page or split.
 */
export function isResourceInContextZone(
  isHosted: boolean,
  layout: { isPortrait: boolean; isConstrainedWidth: boolean },
  accessMode: string | undefined,
  /** Shown in place inside another page, such as an item in a space. */
  isInPlace = false
) {
  return (
    isHosted &&
    !layout.isPortrait &&
    !layout.isConstrainedWidth &&
    (isInPlace || isContextZoneAccessMode(accessMode))
  );
}
