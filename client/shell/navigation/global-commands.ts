import { navigation } from "@nucleum/shell/navigation/navigation";
import { sidebarState } from "@nucleum/shell/leftPanel/sidebar-state";
import { ActionType } from "@nucleum/client/config/action.type";
import type { IAction } from "@nucleum/shared-state/commands/action.type";
import ToastModalPortrait from "@nucleum/shell/notifications/ToastModalPortrait.svelte";
import { Size } from "@21n/ui/elements/size.enum";
import { isInEditMode } from "@nucleum/shared-state/app-context/app.store";
import { Action } from "@nucleum/client/config/action.enum";
import { AccessMode } from "@nucleum/datafn/resource.type";
import Navigator from "@nucleum/shell/navigator/Navigator.svelte";
import ComingSoonView from "@21n/ui/elements/ComingSoonView.svelte";
import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
import { stepContextView } from "@nucleum/shell/shortcuts/context-view-step";
import { isViewKeyLayerOnFront } from "@nucleum/shell/shortcuts/front-layer";
import { stepListItem } from "@nucleum/shell/shortcuts/list-item-step";
import { contextZone } from "@nucleum/shell/topNav/contextZone/context-zone";
import { requestNavigatorFocus } from "@nucleum/shell/navigator/navigator-focus";
import { resolveNavigatorLayer } from "@nucleum/shell/navigator/navigator-layer";

/** Commands owned by shell; assembled in application composition. */
export const shellCommands = {
  mobile_toast: {
    action: Action.MOBILE_TOAST,
    component: ToastModalPortrait,
    type: ActionType.MODAL,
    isMeta: true,
    modalParams: {
      layout: {
        size: Size.xs
      }
    }
  },
  edit_mode: {
    action: Action.EDIT_MODE,
    fn: async () => isInEditMode.toggle(),
    type: ActionType.FUNCTION,
    isMeta: true,
    label: "Edit mode"
  },
  toggle_sidebar: {
    action: Action.TOGGLE_SIDEBAR,
    type: ActionType.FUNCTION,
    label: "Toggle sidebar",
    fn: async () => {
      sidebarState.toggleSidebar();
    }
  },
  go_back: {
    action: Action.GO_BACK,
    label: "Go back",
    isMeta: true,
    type: ActionType.FUNCTION,
    /**
     * Goes back along the access trail from an open resource page, as the
     * page's back control does once no overlay is open above the page,
     * otherwise back in the browser history.
     */
    fn: async () => {
      if (navigation.backInTrail()) return;
      navigation.goBack();
    }
  },
  go_forward: {
    action: Action.GO_FORWARD,
    label: "Go forward",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      navigation.goForward();
    }
  },
  navigator: {
    action: Action.NAVIGATOR,
    icon: "ph:compass-light",
    label: "Navigator",
    type: ActionType.LIVE,
    component: Navigator,
    accessMode: AccessMode.PANEL,
    liveActionParams: {
      size: Size.sm
    }
  },
  open_navigator: {
    action: Action.OPEN_NAVIGATOR,
    label: "Open navigator",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      if (resolveNavigatorLayer(new URL(window.location.href))) {
        requestNavigatorFocus();
        return;
      }
      requireCommandHost().runAction(Action.NAVIGATOR);
    }
  },
  cycle_context_view: {
    action: Action.CYCLE_CONTEXT_VIEW,
    label: "Next view tab",
    type: ActionType.FUNCTION,
    fn: async () => {
      stepContextView(1);
    }
  },
  previous_context_view: {
    action: Action.PREVIOUS_CONTEXT_VIEW,
    label: "Previous view",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      stepContextView(-1);
    }
  },
  next_context_view: {
    action: Action.NEXT_CONTEXT_VIEW,
    label: "Next view",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      stepContextView(1);
    }
  },
  previous_sub_view: {
    action: Action.PREVIOUS_SUB_VIEW,
    label: "Previous sub view",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      if (isViewKeyLayerOnFront()) return;
      contextZone.stepSub(-1);
    }
  },
  previous_list_item: {
    action: Action.PREVIOUS_LIST_ITEM,
    label: "Previous list item",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      stepListItem(-1);
    }
  },
  next_list_item: {
    action: Action.NEXT_LIST_ITEM,
    label: "Next list item",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      stepListItem(1);
    }
  },
  next_sub_view: {
    action: Action.NEXT_SUB_VIEW,
    label: "Next sub view",
    isMeta: true,
    type: ActionType.FUNCTION,
    fn: async () => {
      if (isViewKeyLayerOnFront()) return;
      contextZone.stepSub(1);
    }
  },
  rhombus: {
    action: Action.RHOMBUS,
    icon: "proicons:rhombus",
    label: "Rhombus",
    type: ActionType.LIVE,
    component: ComingSoonView,
    accessMode: AccessMode.PANEL,
    liveActionParams: {
      size: Size.md,
      isOpeningBehaviorConfigurable: true
    }
  }
} satisfies Record<string, IAction | IAction[]>;
