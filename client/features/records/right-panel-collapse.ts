import { writable } from "svelte/store";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import {
  UIState,
  UIStateScope
} from "@nucleum/shared-state/preferences/ui-state/uiState.type";

const scope = { scope: UIStateScope.DAP };

/**
 * Whether resource pages hide their right panel at a wide width. One choice
 * for every page, kept on this device, so a page opened later stays as the
 * last one was left.
 */
export const rightPanelCollapsed = writable<boolean>(
  uiState.getState(UIState.resourceRightPanelCollapsed, scope) === true
);

/** Views a resource page shows as its first view; every other view opens in the right panel. */
export const FIRST_VIEW_PANELS: readonly string[] = [
  ResourcePanelType.DEFAULT,
  ResourcePanelType.NONE,
  ResourcePanelType.CONTENT,
  ResourcePanelType.OVERVIEW,
  ResourcePanelType.INFO
];

/** Whether a view opens in the right panel, such as Links or Side note. */
export function isRightPanelView(panel: string | undefined): panel is string {
  return !!panel && !FIRST_VIEW_PANELS.includes(panel);
}

/** Hides or shows the right panel on every resource page and remembers it. */
export function setRightPanelCollapsed(isCollapsed: boolean) {
  rightPanelCollapsed.set(isCollapsed);
  uiState.setState(UIState.resourceRightPanelCollapsed, isCollapsed, scope);
}
