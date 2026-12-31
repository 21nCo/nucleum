import {
  ActionType,
  ContentType,
  PaintType,
  ThinModeBehavior
} from "@nucleum/client/config/action.type";
import type { Resource } from "@nucleum/datafn/resource.enum";
import type { AccessMode } from "@nucleum/datafn/resource.type";
import type { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  type Embed,
  type OperatingSystem,
  type IAppContext
} from "@nucleum/client/runtime/context.type";
import type { ConfirmationNotification } from "@nucleum/shared-state/notifications/confirmation.type";
import type { ModalParams } from "@21n/ui/elements/modal/popup.type";
import type { IViewStore } from "@21n/ui/environment/view.type";
import type { Size } from "@21n/ui/elements/size.enum";
import type { Component } from "svelte";

/** Imports an action's Svelte component when its surface is first rendered. */
export type ActionComponentLoader = () => Promise<{ default: Component<any> }>;

export type IAction = {
  action: string;
  type: ActionType;
  /**
   * If true, the action will not be shown in command bar.
   */
  isMeta?: boolean;
  /** Only shown with a matching resource context; receives that record's id. */
  resourceContext?: Resource;
  /** Registered URL path for this action. Page routing also matches the action id. */
  path?: string;
  /**
   * function to be called when the action is triggered if the type is {@link ActionType.FUNCTION}
   * @param params
   * @returns
   */
  fn?: (params?: IActionFnParams) => Promise<any>;
  /**
   * The pre condition to be met in order for the action to be shown in command bar.
   * @returns true if the action is shown in command bar, false otherwise.
   */
  preCondition?: () => boolean;
  /**
   * Eager Svelte component for actions that do not use a loader.
   */
  component?: any;
  /** On-demand alternative to `component`. */
  loadComponent?: ActionComponentLoader;

  panel?: any;
  /**
   * Label to be shown in command bar or anywhere else in the app.
   */
  label?: string;
  /**
   * Additional labels for the same action - to improve findability in command bar.
   */
  cmdLabel?: string | { variant: string; label: string }[];
  /**
   * Icon associated with the action.
   */
  icon?: string;
  /**
   * @deprecated
   */
  sections?: string[];
  /**
   * @deprecated
   */
  pagePaint?: PaintType;
  /**
   * @deprecated
   */
  thinModeBehavior?: ThinModeBehavior;
  /**
   * @deprecated
   */
  contentType?: ContentType;
  associatedPlayer?: string;
  /**
   * @deprecated - not used anywhere
   */
  context?: string;
  /**
   * @deprecated - not used anywhere
   */
  params?: any;
  /**
   * If true, app menu will be hidden for this action.
   */
  isMenuHidden?: boolean;
  isInactive?: boolean;
  /**
   * Details of the modal to be shown when the action is triggered if the type is {@link ActionType.MODAL}
   */
  modalParams?: ModalParams;
  /**
   * Details of the confirmation to be shown when the action type is {@link ActionType.CONFIRMATION}
   */
  confirmation?: ConfirmationNotification;
  /**
   * Loading animation component to be shown when the action type is {@link ActionType.PAGE} or {@link ActionType.MODAL}
   */
  loadingComponent?: any;
  /**
   * Search action params to be used when the action type is {@link ActionType.SEARCH_CMD}
   */
  searchActionParams?: {
    /** `onLateResults` replaces the results while this search is still shown. */
    searchCallback?: (
      search: string,
      componentParams?: any,
      onLateResults?: (results: any[]) => void,
      signal?: AbortSignal
    ) => Promise<any>;
    /**
     * @deprecated - use placeholder instead
     */
    itemLabel?: string;
    placeholder?: string | ((params?: any) => string);
    emptyMessage?: string;
    searchResultComponent?: any;
    callback: (item: any, componentParams?: any) => void;
    /**
     * Resource type of search results if already pre-known.
     */
    searchResourceType?: Resource;
  };
  /**
   * Contexts in which the action will be hidden.
   *
   * Ex: Useful to hide certain settings on mobile devices or for certain users.
   */
  hideContext?: (Embed | OperatingSystem | UserDataMode)[];

  /**
   * Used in conjunction with {@link ActionType.RESOURCE} to specify the access mode of the resource.
   */
  accessMode?: AccessMode;

  /**
   * Svelte component to render the label of the resource.
   * Used in contexts like Top bar tabs, search etc
   */
  resourceLabelRenderer?: any;

  /**
   * If true, the action will be rendered as a page in portrait mode irrespective of the action type like Modal or Resource.
   */
  isRenderAsPageInPortrait?: boolean;

  /**
   * Params will be passed via PagePainter -> ComponentResolver
   */
  componentParams?: any;

  /**
   * Parent page action of a page sub-view action. The parent renders the view and
   * receives the path segments after its own path as the `subPath` component param.
   */
  subViewOf?: string;

  /**
   * Page that accepts any path segments after its own path, such as record ids, and
   * receives them as the `subPath` component param without registered sub-views.
   */
  isSubPathOpen?: boolean;

  /**
   * Type of action specific to mobile behavior.
   */
  handsetBehaviorType?: ActionType;
  /**
   * Params for live actions when opened in right panel or in main panel
   */
  liveActionParams?: ILiveActionParams;
};

export type ILiveActionParams = {
  size?: Size;
  isOpeningBehaviorConfigurable?: boolean;
};

export type IActionFnParams = {
  componentParams?: any;
  searchParams?: Record<string, string | boolean | number>;
  view?: IViewStore;
  context?: IAppContext;
};
