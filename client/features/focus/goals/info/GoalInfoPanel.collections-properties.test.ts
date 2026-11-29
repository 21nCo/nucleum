import { cleanup, render } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";

type PaneProps = {
  isPinnedOnly?: boolean;
  isVisibleProps?: boolean;
  onShowAll?: () => void;
};

const mocks = vi.hoisted(() => ({
  panes: [] as PaneProps[],
  collectionRows: 0
}));

vi.mock(
  "@nucleum/features/collections/properties/PropertiesPane.svelte",
  () => ({
    default: (_anchor: Node, props: PaneProps) => {
      mocks.panes.push(props);
    }
  })
);
vi.mock("@nucleum/features/focus/goals/GoalCollectionsRow.svelte", () => ({
  default: () => {
    mocks.collectionRows++;
  }
}));
vi.mock("@nucleum/features/memory/markdown/Markdown.svelte", () => ({
  default: () => {}
}));
vi.mock(
  "@nucleum/features/focus/goals/status/GoalStatusSwitcher.svelte",
  () => ({
    default: () => {}
  })
);
vi.mock("@nucleum/features/focus/goals/info/TimelineCard.svelte", () => ({
  default: () => {}
}));
vi.mock(
  "@nucleum/features/focus/goals/info/GoalInfoEditControl.svelte",
  () => ({
    default: () => {}
  })
);
vi.mock("@nucleum/features/focus/elements/controls/ControlBar.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/focus/player/FocusPlayerTimeText.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/shell/notifications/InlineFeedbackText.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/focus/session.store", async () => {
  const { readable } = await import("svelte/store");
  return {
    activeSession: { isCurrentFocusItem: () => false },
    currentFocusItem: readable(undefined)
  };
});
vi.mock(
  "@nucleum/shared-state/preferences/user-preferences.store",
  async () => {
    const { readable } = await import("svelte/store");
    return { userPreferences: readable({}) };
  }
);
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({ runAction: () => undefined })
}));

import GoalInfoPanel from "@nucleum/features/focus/goals/info/GoalInfoPanel.svelte";
import type { IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";

function fakeObjective() {
  const state = writable({
    id: "objective:1",
    status: "active",
    types: ["collection:1"],
    isInEditMode: false
  });
  return {
    subscribe: state.subscribe,
    id: "objective:1",
    switchPanel: vi.fn(),
    modify: vi.fn()
  } as unknown as IActiveObjectiveStore & {
    switchPanel: ReturnType<typeof vi.fn>;
  };
}

function renderPanel(props: Record<string, unknown>) {
  const objective = fakeObjective();
  render(GoalInfoPanel, { props: { objective, ...props } });
  return objective;
}

afterEach(() => {
  cleanup();
  mocks.panes = [];
  mocks.collectionRows = 0;
});

describe("an objective's collections row at narrow widths", () => {
  it("shows when the top bar doesn't hold the title, as in an overlay", () => {
    renderPanel({ isConstrainedWidth: true, isCollectionsInTopBar: false });
    expect(mocks.collectionRows).toBe(1);
  });

  it("is left out when the top bar shows the collections", () => {
    renderPanel({ isConstrainedWidth: true, isCollectionsInTopBar: true });
    expect(mocks.collectionRows).toBe(0);
  });
});

describe("an objective's properties", () => {
  it("show pinned ones with See all switching to the Properties view", () => {
    const objective = renderPanel({});
    const pane = mocks.panes.at(-1)!;
    expect(pane.isPinnedOnly).toBe(true);
    pane.onShowAll?.();
    expect(objective.switchPanel).toHaveBeenCalledWith("properties");
  });

  it("are all listed in a host without a Properties view, such as a peek", () => {
    renderPanel({ isPropertiesPinnedOnly: false });
    const pane = mocks.panes.at(-1)!;
    expect(pane.isPinnedOnly).toBe(false);
    expect(pane.isVisibleProps).toBeFalsy();
    expect(pane.onShowAll).toBeUndefined();
  });
});
