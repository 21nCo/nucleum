import { tick } from "svelte";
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

/** The toggle to take focus when it appears, after the other one was used. */
let toggleToFocus: "show" | "hide" | undefined;

/**
 * Hides or shows the right panel from its own toggle. The button that
 * replaces the toggle takes focus as it appears, so keyboard focus stays on
 * the control that undoes it.
 */
export function toggleRightPanel(isCollapsed: boolean) {
  const which = isCollapsed ? "show" : "hide";
  toggleToFocus = which;
  setRightPanelCollapsed(isCollapsed);
  tick().then(() => {
    if (toggleToFocus === which) toggleToFocus = undefined;
  });
}

/** Focuses the toggle's button in `cell` when it is the one waiting for focus. */
export function focusPendingToggle(which: "show" | "hide", cell: HTMLElement) {
  if (toggleToFocus !== which) return;
  toggleToFocus = undefined;
  cell.querySelector<HTMLElement>("button")?.focus();
}

/** Hides or shows the right panel on every resource page and remembers it. */
export function setRightPanelCollapsed(isCollapsed: boolean) {
  rightPanelCollapsed.set(isCollapsed);
  uiState.setState(UIState.resourceRightPanelCollapsed, isCollapsed, scope);
}
