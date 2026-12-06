import { navigation } from "@nucleum/shell/navigation/navigation";
import { get } from "svelte/store";

import { goto } from "$app/navigation";
import { page } from "$app/state";

import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";

import context from "@nucleum/client/runtime/context.store";

import { logger } from "@nucleum/client/runtime/logging/logger";
import { resolveLocationTarget } from "@nucleum/shell/navigation/link-target";

const nativeProtocol = `${import.meta.env?.VITE_CUSTOM_PROTOCOL ?? "tauri"}:`;
const nativeEntryPath = "/index.html";
const reloadPathParam = "nativeReloadPath";

/** Reloads via the bundled document when the current route has no native file. */
export async function reloadCurrentApp() {
  const location = window.location;
  if (location.protocol !== nativeProtocol) {
    location.reload();
    return;
  }
  const entry = new URL(location.href);
  if (entry.pathname !== nativeEntryPath) {
    entry.searchParams.set(reloadPathParam, entry.pathname);
    entry.pathname = nativeEntryPath;
  }
  location.replace(entry.href);
}

/** Restores the route and its state in the URL after loading the native entry document. */
export async function restoreNativeReloadPath() {
  const entry = new URL(window.location.href);
  if (entry.protocol !== nativeProtocol || entry.pathname !== nativeEntryPath)
    return;
  const path = entry.searchParams.get(reloadPathParam);
  if (!path) return;

  entry.searchParams.delete(reloadPathParam);
  if (path.startsWith("/") && !path.startsWith("//")) entry.pathname = path;
  try {
    await goto(entry.href, { replaceState: true });
  } catch (error) {
    logger.warn({ at: "restoreNativeReloadPath", error });
  }
}

function handleCustomNavigation(event: any) {
  logger.log({
    at: "handleCustomNavigation",
    event,
    path: event.detail?.path
  });
  logger.info({
    at: "BaseLayer.handleCustomNavigation",
    path: event.detail?.path,
    isReload: event.detail?.isReload,
    replaceState: event.detail?.replaceState,
    currentPath: window.location.pathname,
    protocol: window.location.protocol,
    isEmbed: get(context).isEmbed
  });
  if (event.detail?.isReload) {
    if (!get(context).isEmbed) window.location.reload();
    else {
      goto(
        (import.meta.env?.VITE_CUSTOM_PROTOCOL ?? "tauri") +
          "://localhost/index.html"
      );
    }
  }
  const host = window.location.host;
  if (
    event.detail.path &&
    ((event.detail.path.includes("http") &&
      event.detail.path.includes(host) &&
      !event.detail.path.includes("/oauth/")) ||
      !event.detail.path.includes("http")) &&
    !event.detail.path.includes("mailto:") &&
    !event.detail.path.includes("//oauthsignin")
  ) {
    const replaceState = event.detail?.replaceState ?? false;
    const state =
      event.detail?.state ?? (replaceState ? page.state : undefined);
    goto(event.detail.path, {
      replaceState,
      ...(state ? { state: state as App.PageState } : {})
    });
  } else if (event.detail.path) {
    const target = resolveLocationTarget(
      event.detail.path,
      window.location.href
    );
    if (target) window.location.href = target;
  }
}

function handleToggleSearchParam(event: any) {
  navigation.toggleSearchParam(event.detail);
}

function handlePlaceholderClick(event: Event) {
  const target = event.target as HTMLElement | null;
  if (target?.tagName === "PLACEHOLDER" && target.dataset?.href) {
    navigation.openLink(target.dataset.href);
  }
}
/** Installs browser navigation event handlers and returns their disposer. */
export function installBrowserNavigation() {
  window.addEventListener(
    GlobalEvent.CUSTOM_NAVIGATION,
    handleCustomNavigation
  );
  window.addEventListener(
    GlobalEvent.TOGGLE_SEARCH_PARAM,
    handleToggleSearchParam
  );
  window.addEventListener("click", handlePlaceholderClick);
  const handlePopState = () =>
    navigation.setCurrentPath(document.location.pathname);
  window.addEventListener("popstate", handlePopState);
  return () => {
    window.removeEventListener(
      GlobalEvent.CUSTOM_NAVIGATION,
      handleCustomNavigation
    );
    window.removeEventListener(
      GlobalEvent.TOGGLE_SEARCH_PARAM,
      handleToggleSearchParam
    );
    window.removeEventListener("click", handlePlaceholderClick);
    window.removeEventListener("popstate", handlePopState);
  };
}
