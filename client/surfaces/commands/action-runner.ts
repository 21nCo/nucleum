import { navigation } from "@nucleum/shell/navigation/navigation";
import { get } from "svelte/store";

import { Resource } from "@nucleum/datafn/resource.enum";

import { ActionType } from "@nucleum/client/config/action.type";

import modalEvent from "@nucleum/shell/overlays/modal.store";
import view from "@21n/ui/environment/view.store";
import context from "@nucleum/client/runtime/context.store";
import { confirmationNotification } from "@nucleum/shared-state/notifications/notification.store";
import { appEvents } from "@nucleum/shared-state/events/app-events.store";
import { Embed } from "@nucleum/client/runtime/context.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import { Action } from "@nucleum/client/config/action.enum";
import { type Event } from "@nucleum/shared-state/events/event.enum";
import { logger } from "@nucleum/client/runtime/logging/logger";

import account from "@nucleum/client/runtime/account/account.store";

import { resourceAction } from "@nucleum/datafn/resource.utils";

import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { resolveEffectiveLiveActionAccessMode } from "@nucleum/shared-state/commands/live-action-access";
import { isOverlayAbovePage } from "@nucleum/shell/navigator/navigator-layer";
import { isLayerCloseRefused } from "@nucleum/shell/navigation/layer-close-refusal";
import { NOT_FOUND_PATH } from "@nucleum/shell/navigation/not-found";

/** Executes the product command registry supplied by application composition. */
export const actionRunner = {
  resolveAction: (slug: string) => {
    const actions = get(appStore).actions;
    let action = actions.find(
      (x) => x.action?.toLowerCase() == slug.toLowerCase()
    );
    const contextData = get(context);
    const accountData = get(account);
    if (action && action.hideContext?.includes(contextData.embed)) return null;
    if (action && action.hideContext?.includes(contextData.os)) return null;
    if (action && action.hideContext?.includes(accountData.dataMode))
      return null;
    if (action) return action;
    return null;
  },
  /**
   * Runs the registered command for `slug` and opens the not-found page if it
   * is unavailable. On a handset, `handsetBehaviorType`, when set, replaces
   * the action type before dispatch. Link, function, search-command, event,
   * and configured confirmation actions ignore `isReturnIfComponent`; a link
   * without a URL or a function action without `fn` does nothing. For other
   * actions the flag returns the action instead of opening it. Search
   * parameter values are strings, booleans, or numbers.
   */
  runAction: (
    slug: string,
    params: {
      componentParams?: any;
      isReturnIfComponent?: boolean;
      searchParams?: Record<string, string | boolean | number>;
    } = {
      componentParams: undefined,
      isReturnIfComponent: false,
      searchParams: undefined
    }
  ) => {
    let action = actionRunner.resolveAction(slug);
    logger.log({ at: "runAction", action, slug, params });
    if (!action) {
      void navigation.gotoPath(`/${NOT_FOUND_PATH}`);
      return;
    }
    const store = get(appStore);
    const ctx = get(context);
    const viewData = get(view);
    const isRenderAsPage =
      action.isRenderAsPageInPortrait && viewData.isPortrait;
    if (ctx.embed === Embed.HANDSET) {
      action.type = action.handsetBehaviorType ?? action.type;
    }
    if (action.type === ActionType.LINK) {
      const url = store.appData.urls?.[action.action];
      if (!url) return;
      if (url) return navigation.openLink(url);
    } else if (action.type === ActionType.FUNCTION) {
      if (!action.fn) return;
      return action.fn({
        componentParams: params?.componentParams,
        searchParams: params?.searchParams,
        view: viewData,
        context: ctx
      });
    } else if (action.type === ActionType.SEARCH_CMD) {
      actionRunner.runAction(Action.CMD, {
        componentParams: {
          command: action.action,
          commandType: action.type,
          componentParams: params?.componentParams
        }
      });
    } else if (action.type === ActionType.EVENT) {
      appEvents.publish(action.action as Event, params?.componentParams);
    } else if (action.type === ActionType.CONFIRMATION && action.confirmation) {
      confirmationNotification.notify(action.confirmation);
    } else if (params.isReturnIfComponent) {
      return action;
    } else if (action.type === ActionType.RESOURCE && !isRenderAsPage) {
      navigation.openResource(
        action.action,
        action.accessMode ?? AccessMode.PAGE,
        {
          searchParams: params?.searchParams
        }
      );
    } else if (action.type === ActionType.MODAL && !isRenderAsPage) {
      modalEvent.notify({
        path: action.action,
        isShow: true,
        componentParams: {
          ...(action?.componentParams ?? {}),
          ...(params?.componentParams ?? {})
        },
        ...action.modalParams
      });
      if (params?.searchParams) {
        navigation.toggleSearchParam(params.searchParams);
      }
    } else if (action.type === ActionType.LIVE) {
      const mode = resolveEffectiveLiveActionAccessMode(action, viewData);
      const openLayers = new URLSearchParams(window.location.search);
      if (openLayers.get(mode) === slug) {
        if (isLayerCloseRefused(mode)) return;
        navigation.toggleSearchParam([mode]);
      } else {
        const isOpenIn = (layer: AccessMode) => openLayers.get(layer) === slug;
        const closedLayers = [
          ...(mode === AccessMode.OVERLAY && !isOverlayAbovePage(slug)
            ? [AccessMode.PAGE, AccessMode.BESIDE_PAGE, AppSearchParam.MAX]
            : []),
          ...(mode === AccessMode.PANEL && isOpenIn(AccessMode.OVERLAY)
            ? [AccessMode.OVERLAY, AppSearchParam.MAX]
            : []),
          ...(mode === AccessMode.OVERLAY && isOpenIn(AccessMode.PANEL)
            ? [AccessMode.PANEL]
            : [])
        ];
        const isRefused = [mode, ...closedLayers].some((layer) =>
          isLayerCloseRefused(layer as AccessMode)
        );
        if (isRefused) return;
        navigation.toggleSearchParam({
          ...Object.fromEntries(closedLayers.map((layer) => [layer, null])),
          [mode]: slug
        });
      }
    } else if (action.component || action.loadComponent) {
      logger.log({
        at: "running action",
        action,
        searchParams: params?.searchParams
      });
      navigation.gotoPath("/" + (action.path ?? action.action), {
        queryParams: params?.searchParams
      });
      return;
    }
  },
  runResourceAction: (
    resource: Resource,
    action: ResourceActionType,
    params?: any
  ) => {
    return actionRunner.runAction(resourceAction(resource, action), params);
  }
};
