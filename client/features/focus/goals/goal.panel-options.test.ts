import { describe, expect, it } from "vitest";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { resolvePanelOptions } from "@nucleum/features/focus/goals/goal.store";
import type { IActiveObjective } from "@nucleum/features/focus/goals/goal.type";

const objective = { id: "objective:1" } as unknown as IActiveObjective;

describe("resolvePanelOptions", () => {
  it("names an objective's default view Overview at the wide width", () => {
    expect(resolvePanelOptions(objective)[0]).toMatchObject({
      value: ResourcePanelType.OVERVIEW,
      label: "Overview",
      icon: "overview"
    });
  });

  it("starts with the objective itself, then its Overview, at a narrow width", () => {
    const options = resolvePanelOptions(objective, {
      isConstrainedWidth: false,
      isThreeColumned: false
    });
    expect(options.slice(0, 2)).toMatchObject([
      { value: ResourcePanelType.OVERVIEW, label: "Objective" },
      { value: ResourcePanelType.DEFAULT, label: "Overview" }
    ]);
    expect(options.map((option) => option.value)).not.toContain(
      ResourcePanelType.SUB
    );
  });

  it("keeps the phone layout's views", () => {
    expect(
      resolvePanelOptions(objective, { isConstrainedWidth: true })
        .slice(0, 3)
        .map((option) => option.value)
    ).toEqual([
      ResourcePanelType.DEFAULT,
      ResourcePanelType.SUB,
      ResourcePanelType.TASKS
    ]);
  });
});
