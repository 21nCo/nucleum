import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import type { IFocusItem } from "@nucleum/features/focus/session.type";

const mocks = vi.hoisted(() => ({
  startTask: vi.fn(),
  stopCurrentFocusItem: vi.fn(),
  openResource: vi.fn(),
  setCurrentFocusItem: (_item: unknown) => {}
}));

vi.mock("@nucleum/features/focus/session.store", async () => {
  const { writable } = await import("svelte/store");
  const currentFocusItem = writable<unknown>(undefined);
  mocks.setCurrentFocusItem = currentFocusItem.set;
  return {
    activeSession: {
      ...writable({ isSessionRunning: true, intervals: [] }),
      startTask: mocks.startTask,
      stopCurrentFocusItem: mocks.stopCurrentFocusItem
    },
    currentFocusItem,
    focusItemsStore: writable({ items: [] })
  };
});

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { openResource: mocks.openResource }
}));

vi.mock("@nucleum/features/focus/elements/focusitem/AddTodo.svelte", () => ({
  default: () => {}
}));

vi.mock("@nucleum/features/focus/elements/focusitem/FocusTask.svelte", () => ({
  default: () => {}
}));

import FocusItem from "./FocusItem.svelte";

const focusItem = {
  id: "objective:fake-child",
  tasks: [],
  blocks: []
} as unknown as IFocusItem;

const objective = {
  id: "objective:fake-child",
  label: "Fake child goal",
  parent: [{ id: "objective:fake-parent", label: "Fake parent" }]
} as unknown as IObjectiveThumb;

describe("FocusItem objective row in a running session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setCurrentFocusItem(undefined);
  });

  it("starts focus once from the parent breadcrumb", async () => {
    render(FocusItem, { props: { focusItem, objectives: [objective] } });
    await fireEvent.click(screen.getAllByText("Fake parent")[0]);
    expect(mocks.startTask).toHaveBeenCalledExactlyOnceWith(focusItem.id);
    expect(mocks.openResource).not.toHaveBeenCalled();
  });

  it("stops focus once from the parent breadcrumb", async () => {
    mocks.setCurrentFocusItem(focusItem);
    render(FocusItem, { props: { focusItem, objectives: [objective] } });
    await fireEvent.click(screen.getAllByText("Fake parent")[0]);
    expect(mocks.stopCurrentFocusItem).toHaveBeenCalledOnce();
    expect(mocks.startTask).not.toHaveBeenCalled();
  });

  it("opens the goal from its title without changing focus", async () => {
    render(FocusItem, { props: { focusItem, objectives: [objective] } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Fake child goal" })
    );
    expect(mocks.openResource).toHaveBeenCalledOnce();
    expect(mocks.startTask).not.toHaveBeenCalled();
  });
});
