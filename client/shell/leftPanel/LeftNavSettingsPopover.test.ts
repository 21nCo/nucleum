import { fireEvent, render } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setUserMenuItems: vi.fn(),
  userItems: ["note"]
}));

vi.mock("@nucleum/shell/navigation/app-menu.store", () => ({
  appMenuStore: {
    get: () => ({ sample: { user: mocks.userItems } }),
    setUserMenuItems: mocks.setUserMenuItems
  }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  acquireDnDPage: () => () => undefined,
  appStore: {
    subscribe: (run: (value: unknown) => void) => {
      run({ product: "sample" });
      return () => undefined;
    }
  }
}));
vi.mock("@nucleum/datafn/resource.utils", () => ({
  resolveProductResources: () => ["note", "task"],
  shiftResourceInArray: (items: unknown[]) => items
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: () => false, setState: vi.fn() }
}));

import LeftNavSettingsPopover from "./LeftNavSettingsPopover.svelte";

describe("LeftNavSettingsPopover", () => {
  beforeEach(() => mocks.setUserMenuItems.mockClear());

  it("names each pin switch, shows its state and saves a change", async () => {
    const { getByRole } = render(LeftNavSettingsPopover);
    const note = getByRole("checkbox", { name: "Notes" }) as HTMLInputElement;
    const task = getByRole("checkbox", { name: "Tasks" }) as HTMLInputElement;
    expect([note.checked, task.checked]).toEqual([true, false]);

    await fireEvent.click(task);
    expect(mocks.setUserMenuItems).toHaveBeenLastCalledWith(["note", "task"]);
    await fireEvent.click(note);
    expect(mocks.setUserMenuItems).toHaveBeenLastCalledWith(["task"]);
    expect([note.checked, task.checked]).toEqual([false, true]);
    expect(mocks.setUserMenuItems).toHaveBeenCalledTimes(2);
  });

  it("keeps each pin switch out of other controls and in its row's only label", async () => {
    const { getAllByTestId } = render(LeftNavSettingsPopover);
    const rows = getAllByTestId("leftnav-pin-resource");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const box = row.querySelector("input") as HTMLInputElement;
      expect(box.closest("button, [role=button]")).toBeNull();
      const labels = row.querySelectorAll("label");
      expect(labels).toHaveLength(1);
      const before = box.checked;
      await fireEvent.click(labels[0]);
      expect(box.checked).toBe(!before);
    }
    expect(mocks.setUserMenuItems).toHaveBeenCalledTimes(2);
  });
});
