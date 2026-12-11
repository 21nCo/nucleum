import { describe, expect, it } from "vitest";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { resolvePanelOptions } from "@nucleum/features/focus/goals/goal.store";
import type { IActiveObjective } from "@nucleum/features/focus/goals/goal.type";

describe("resolvePanelOptions", () => {
  it("names an objective's default view Overview", () => {
    const objective = { id: "objective:1" } as unknown as IActiveObjective;
    expect(resolvePanelOptions(objective)[0]).toMatchObject({
      value: ResourcePanelType.OVERVIEW,
      label: "Overview",
      icon: "overview"
    });
  });
});
