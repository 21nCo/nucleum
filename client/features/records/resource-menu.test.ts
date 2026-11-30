import { describe, expect, it } from "vitest";
import { buildResourceMenu } from "@nucleum/features/records/resource-menu";

const item = (value: string) => ({ value, label: value });

describe("buildResourceMenu", () => {
  it("orders groups the same way for every page and drops empty ones", () => {
    const menu = buildResourceMenu({
      danger: [item("trash")],
      open: [item("maximize")],
      state: [item("star")],
      share: [item("copyLink")],
      edit: []
    });
    expect(menu.map((group) => group.group)).toEqual([
      "state",
      "share",
      "open",
      "more"
    ]);
  });

  it("puts a page's own group after edit and before view", () => {
    const menu = buildResourceMenu({
      edit: [item("edit")],
      page: { group: "focus", items: [item("focusNow")] },
      view: [item("properties")]
    });
    expect(menu.map((group) => group.group)).toEqual(["edit", "focus", "view"]);
  });

  it("marks state as switches when asked", () => {
    const [state] = buildResourceMenu({
      state: [item("star")],
      isStateToggles: true
    });
    expect(state).toMatchObject({ group: "state", isToggleGroup: true });
  });
});
