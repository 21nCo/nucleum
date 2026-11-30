import { describe, expect, it } from "vitest";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { isNodeContentShownNarrow } from "@nucleum/features/memory/node/node-layout";

describe("isNodeContentShownNarrow", () => {
  it("shows the document on the overview a non-media note opens on, and on its content views", () => {
    for (const panel of [
      ResourcePanelType.OVERVIEW,
      ResourcePanelType.CONTENT,
      ResourcePanelType.DEFAULT,
      ResourcePanelType.NONE
    ]) {
      expect(isNodeContentShownNarrow(panel)).toBe(true);
    }
  });

  it("gives the screen to a side panel such as Links or Activity", () => {
    for (const panel of [
      ResourcePanelType.LINKS,
      ResourcePanelType.ACTIVITY,
      ResourcePanelType.SIDENOTES,
      ResourcePanelType.PROPERTIES
    ]) {
      expect(isNodeContentShownNarrow(panel)).toBe(false);
    }
  });
});
