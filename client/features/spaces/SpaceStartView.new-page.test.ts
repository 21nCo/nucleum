import { render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import SpaceStartView from "@nucleum/features/spaces/SpaceStartView.svelte";

function renderStartView(onNewPage?: () => void) {
  return render(SpaceStartView, {
    props: {
      recent: [],
      starred: [],
      targets: {},
      hasItems: false,
      onOpen: () => undefined,
      onNewPage,
      onEditItems: () => undefined
    }
  });
}

describe("an empty space's start view", () => {
  it("offers New page and Add items where pages can be written", () => {
    renderStartView(vi.fn());
    expect(screen.getByTestId("space-start-new-page")).toBeTruthy();
    expect(screen.getByTestId("space-start-edit")).toBeTruthy();
    expect(
      screen.getByText(
        "Write a page or add existing items to start building it."
      )
    ).toBeTruthy();
  });

  it("points to Add items only where pages can't be written", () => {
    renderStartView();
    expect(screen.queryByTestId("space-start-new-page")).toBeNull();
    expect(screen.getByTestId("space-start-edit")).toBeTruthy();
    expect(
      screen.getByText("Add existing items to start building it.")
    ).toBeTruthy();
  });

  it("names no record types once the space has items", () => {
    render(SpaceStartView, {
      props: {
        recent: [],
        starred: [],
        targets: {},
        hasItems: true,
        onOpen: () => undefined,
        onEditItems: () => undefined
      }
    });
    expect(
      screen.getByText("Items you open show up here next time.")
    ).toBeTruthy();
  });
});
