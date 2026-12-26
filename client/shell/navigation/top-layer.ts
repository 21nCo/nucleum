import { get } from "svelte/store";
import { AccessMode } from "@nucleum/datafn/resource.type";
import {
  isPageFullScreenOwner,
  isPageOpenedInFullScreen
} from "@nucleum/shell/navigation/full-screen-origin";
import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
import { fullScreen } from "@nucleum/shell/overlays/modal.store";
import { isOverlayAbovePage } from "@nucleum/shell/navigator/navigator-layer";
import view from "@21n/ui/environment/view.store";

/** Layers the shell can close, from the top of the stack down. */
export type TopLayer =
  | "overlay"
  | "panel"
  | "bulk"
  | "beside-page"
  | "full-screen"
  | "page"
  | "beside-base";

/**
 * Whether the overlay `overlay` is drawn above every other open layer: with no
 * resource page open, or when it is an overlay drawn above the page, such as
 * the navigator. An overlay opened under a resource page stays beneath it.
 */
export function isOverlayOnTop(
  overlay: string | null | undefined,
  page: string | null | undefined
) {
  return !!overlay && (!page || isOverlayAbovePage(overlay));
}

/**
 * Whether a layer is drawn over the right panel, which then stays mounted but
 * hidden until that layer closes: an overlay shown in full screen, or, while
 * the panel shows as a full-screen sheet, an overlay on top.
 */
export function isRightPanelCovered(params: {
  overlay: string | null | undefined;
  page: string | null | undefined;
  isMax: boolean;
  isSheet: boolean;
}) {
  const { overlay, page, isMax, isSheet } = params;
  return (
    (!!overlay && isMax && !page) || (isSheet && isOverlayOnTop(overlay, page))
  );
}

/**
 * Resolves the topmost closable layer: overlay, then right panel, then bulk
 * selection, then the split beside the resource page, then full screen, then
 * the resource page, then the split next to the base page. A resource page
 * opened from an overlay covers it, so that overlay comes after the page,
 * except an overlay drawn above the page, such as the navigator.
 * The portrait layout does not render the split beside the page or the
 * maximized page (NavigationLayout), so neither is a layer there, even when
 * history or a link restores it in the URL.
 */
export function resolveTopLayer(
  searchParams: URLSearchParams,
  bulkCount: number,
  options?: {
    isIncludePanel?: boolean;
    isIncludeFullScreen?: boolean;
    isPortrait?: boolean;
  }
): TopLayer | undefined {
  const isPageOpen = !!searchParams.get(AccessMode.PAGE);
  const overlay = searchParams.get(AccessMode.OVERLAY);
  const isOverlayOpen = !!overlay;
  const isPortrait = options?.isPortrait ?? view.get().isPortrait;
  if (isOverlayOnTop(overlay, searchParams.get(AccessMode.PAGE)))
    return "overlay";
  if (options?.isIncludePanel !== false && searchParams.get(AccessMode.PANEL))
    return "panel";
  if (bulkCount > 0) return "bulk";
  if (!isPortrait && searchParams.get(AccessMode.BESIDE_PAGE))
    return "beside-page";
  if (
    !isPortrait &&
    options?.isIncludeFullScreen !== false &&
    isPageOpen &&
    searchParams.get(AppSearchParam.MAX)
  )
    return "full-screen";
  if (isPageOpen) return "page";
  if (isOverlayOpen) return "overlay";
  if (searchParams.get(AccessMode.BESIDE_BASE)) return "beside-base";
  return undefined;
}

/**
 * Accessible name of the top bar close control, which skips the right panel
 * and full screen: "Clear selection" while a bulk selection is the layer it
 * closes, otherwise "Close".
 */
export function resolveCloseControlLabel(
  searchParams: URLSearchParams,
  bulkCount: number
) {
  return resolveTopLayer(searchParams, bulkCount, {
    isIncludePanel: false,
    isIncludeFullScreen: false
  }) === "bulk"
    ? "Clear selection"
    : "Close";
}

/** What the top bar's top-left control does to the topmost layer. */
export type TopBarControl = "minimize" | "clear-selection" | "close";

/**
 * Options of the top bar's top-left control, which skips the right panel.
 * It includes full screen only while the open page owns it, so a page over a
 * full screen overlay closes, keeping the overlay in full screen.
 */
function resolveTopBarLayerOptions(
  searchParams: URLSearchParams,
  fullScreenPath: string | undefined
) {
  return {
    isIncludePanel: false,
    isIncludeFullScreen: isPageFullScreenOwner(searchParams, fullScreenPath)
  };
}

/**
 * Resolves the top bar's top-left control from the same layer order as Esc:
 * Minimize only when the maximized page is the topmost layer, so an overlay
 * drawn above it, a beside page or a bulk selection closes first.
 */
export function resolveTopBarControl(
  searchParams: URLSearchParams,
  bulkCount: number,
  fullScreenPath: string | undefined = fullScreen.get().path
): TopBarControl {
  const layer = resolveTopLayer(
    searchParams,
    bulkCount,
    resolveTopBarLayerOptions(searchParams, fullScreenPath)
  );
  if (layer === "full-screen") return "minimize";
  return layer === "bulk" ? "clear-selection" : "close";
}

/** Runs the top bar's top-left control. Returns the closed layer. */
export function closeTopBarLayer(): TopLayer | undefined {
  const searchParams = new URLSearchParams(window.location.search);
  return closeTopLayer(
    resolveTopBarLayerOptions(searchParams, fullScreen.get().path)
  );
}

const layerParams: Partial<Record<TopLayer, AccessMode>> = {
  overlay: AccessMode.OVERLAY,
  panel: AccessMode.PANEL,
  "beside-page": AccessMode.BESIDE_PAGE,
  page: AccessMode.PAGE,
  "beside-base": AccessMode.BESIDE_BASE
};

const closeRefusals = new Map<AccessMode, Set<() => boolean>>();

/**
 * Lets what is shown in a layer refuse to close it. `refuses` runs when the
 * user closes the layer, and tells the user why when it returns true. Returns
 * the function that ends it.
 */
export function refuseLayerClose(layer: AccessMode, refuses: () => boolean) {
  const refusals = closeRefusals.get(layer) ?? new Set();
  closeRefusals.set(layer, refusals.add(refuses));
  return () => {
    refusals.delete(refuses);
  };
}

/** Whether something shown in `layer` refuses to close it now. */
export function isLayerCloseRefused(layer: AccessMode) {
  return [...(closeRefusals.get(layer) ?? [])].some((refuses) => refuses());
}

/** Whether `layer` stays open. Leaving full screen counts only when it closes the page. */
function isTopLayerCloseRefused(
  layer: TopLayer,
  searchParams: URLSearchParams
) {
  if (layer === "full-screen" && !isPageOpenedInFullScreen(searchParams)) {
    return false;
  }
  const param = layer === "full-screen" ? AccessMode.PAGE : layerParams[layer];
  return !!param && isLayerCloseRefused(param);
}

/**
 * Whether closing `layer` goes through `navigation.minimizeFullScreen()`: the
 * full screen layer, or, in portrait, a page opened straight into full screen,
 * which portrait shows as a plain page.
 */
function isFullScreenExit(layer: TopLayer, searchParams: URLSearchParams) {
  if (layer === "full-screen") return true;
  return (
    layer === "page" &&
    view.get().isPortrait &&
    !!searchParams.get(AppSearchParam.MAX) &&
    isPageOpenedInFullScreen(searchParams)
  );
}

/**
 * Closes an overlay layer that has its own way out: an overlay drawn above the
 * page closes alone, and an overlay shown in full screen leaves full screen.
 * Returns whether it closed anything; otherwise the overlay closes as usual.
 */
function closeOverlayInPlace(searchParams: URLSearchParams): boolean {
  const overlay = searchParams.get(AccessMode.OVERLAY);
  if (searchParams.get(AccessMode.PAGE) && isOverlayAbovePage(overlay)) {
    navigation.toggleSearchParam([AccessMode.OVERLAY]);
    return true;
  }
  const fullScreenPath = fullScreen.get().path;
  const isMax = !!searchParams.get(AppSearchParam.MAX);
  if (fullScreenPath && (isMax || fullScreenPath === overlay)) {
    fullScreen.hide();
    return true;
  }
  if (isMax) {
    navigation.toggleSearchParam([AccessMode.OVERLAY, AppSearchParam.MAX]);
    return true;
  }
  return false;
}

/**
 * Closes the topmost layer. The top bar close button skips the right panel,
 * which has its own toggle, and closes a full screen page instead of only
 * leaving full screen; Esc includes both. Full screen minimizes: a page opened
 * straight into it returns to the view it was opened from, and portrait,
 * which shows such a page as a plain page, closes it the same way. Returns
 * the closed layer, or undefined when nothing closed, also because the layer
 * refused it with {@link refuseLayerClose}.
 */
export function closeTopLayer(options?: {
  isIncludePanel?: boolean;
  isIncludeFullScreen?: boolean;
  /** Selection size observed when the triggering key was first seen. */
  bulkCount?: number;
}): TopLayer | undefined {
  const searchParams = new URLSearchParams(window.location.search);
  const layer = resolveTopLayer(
    searchParams,
    options?.bulkCount ?? get(bulkEditStore.count),
    options
  );
  if (!layer) return undefined;
  if (layer === "bulk") {
    bulkEditStore.reset();
    return layer;
  }
  if (isTopLayerCloseRefused(layer, searchParams)) return undefined;
  if (isFullScreenExit(layer, searchParams)) {
    navigation.minimizeFullScreen();
    return layer;
  }
  if (layer === "overlay" && closeOverlayInPlace(searchParams)) return layer;
  const param = layerParams[layer];
  if (!param) return undefined;
  if (layer === "overlay" || layer === "panel") {
    navigation.toggleSearchParam([param]);
  } else {
    navigation.closeResource({ accessMode: param, isHistoryBack: true });
  }
  return layer;
}
