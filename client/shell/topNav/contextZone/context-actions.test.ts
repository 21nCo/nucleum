import { afterEach, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import { setRightPanelSheetShown } from "@nucleum/shell/rightPanel/right-panel-visibility";

const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  contextZone.setVisibleLayers(undefined);
});

describe("contextActions.active", () => {
  it("ignores actions of a layer covered by a page", () => {
    cleanups.push(
      contextActions.register(
        { id: "beside", layer: 1 },
        { id: "node:a", resource: "node", resolve: () => [] }
      )
    );
    expect(get(contextActions.active)?.id).toBe("node:a");
    contextZone.setVisibleLayers([2, 3]);
    expect(get(contextActions.active)).toBeUndefined();
  });
});

describe("context actions under a right panel sheet", () => {
  it("suspends and restores both the selected record and its actions", () => {
    const entry = { id: "node:a", resource: "node", resolve: () => [] };
    cleanups.push(contextZone.registerPane(BASE_CONTEXT_ZONE_PANE));
    cleanups.push(contextActions.register(BASE_CONTEXT_ZONE_PANE, entry));
    expect(get(contextActions.selectedRecord)?.id).toBe(entry.id);
    expect(get(contextActions.activeMenu)?.id).toBe(entry.id);

    setRightPanelSheetShown(true);
    try {
      expect(get(contextActions.selectedRecord)).toBeUndefined();
      expect(get(contextActions.activeMenu)).toBeUndefined();
    } finally {
      setRightPanelSheetShown(false);
    }

    expect(get(contextActions.selectedRecord)?.id).toBe(entry.id);
    expect(get(contextActions.activeMenu)?.id).toBe(entry.id);
  });
});
