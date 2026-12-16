import { writable } from "svelte/store";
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

/** Hides or shows the right panel on every resource page and remembers it. */
export function setRightPanelCollapsed(isCollapsed: boolean) {
  rightPanelCollapsed.set(isCollapsed);
  uiState.setState(UIState.resourceRightPanelCollapsed, isCollapsed, scope);
}
