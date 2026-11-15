import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import {
  UIState,
  UIStateScope
} from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import { pushSpaceRecent } from "@nucleum/features/spaces/space-start";

type SpaceRecents = Record<string, string[]>;

function readAll(): SpaceRecents {
  const value = uiState.getState(UIState.spaceRecentItems, {
    scope: UIStateScope.DEVICE
  });
  return value && typeof value === "object" ? (value as SpaceRecents) : {};
}

/** Side nav item ids recently opened in a space on this device, newest first. */
export function readSpaceRecents(spaceId: string): string[] {
  const list = readAll()[spaceId];
  return Array.isArray(list) ? list : [];
}

/** Records that a side nav item was opened in a space; returns the new list. */
export function recordSpaceRecent(spaceId: string, itemId: string) {
  const next = pushSpaceRecent(readSpaceRecents(spaceId), itemId);
  uiState.setState(
    UIState.spaceRecentItems,
    { ...readAll(), [spaceId]: next },
    { scope: UIStateScope.DEVICE }
  );
  return next;
}
