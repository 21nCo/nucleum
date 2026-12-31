import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SearchResultsPopover from "./SearchResultsPopover.svelte";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SearchResultsPopover loading state", () => {
  it("settles to the empty state when no keystroke reaches the popover", async () => {
    vi.useFakeTimers();
    const searchCallback = vi.fn().mockResolvedValue([]);
    const { findByText, queryByText } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true
    });
    expect(queryByText("Searching...")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(searchCallback).toHaveBeenCalledWith("");
    vi.useRealTimers();
    expect(await findByText("No results found")).toBeTruthy();
    expect(queryByText("Searching...")).toBeNull();
  });

  it("ends a search that never settles in the empty state", async () => {
    vi.useFakeTimers();
    const searchCallback = vi.fn(() => new Promise(() => {}));
    const { findByText, queryByText } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(queryByText("Searching...")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(await findByText("No results found")).toBeTruthy();
  });

  it("shows results returned by the initial search", async () => {
    vi.useFakeTimers();
    const searchCallback = vi
      .fn()
      .mockResolvedValue([{ id: "node:a", label: "Verify page one" }]);
    const { findByText } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true
    });
    await vi.advanceTimersByTimeAsync(600);
    vi.useRealTimers();
    expect(await findByText("Verify page one")).toBeTruthy();
  });

  it("does not search on mount without search feedback", async () => {
    vi.useFakeTimers();
    const searchCallback = vi
      .fn()
      .mockResolvedValue([{ id: "objective:a", label: "First objective" }]);
    const onSelect = vi.fn();
    const onEmptyEnter = vi.fn();
    const { component } = render(SearchResultsPopover, {
      searchCallback,
      onSelect,
      onEmptyEnter
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(searchCallback).not.toHaveBeenCalled();
    component.keyup(new KeyboardEvent("keyup", { key: "Enter" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onEmptyEnter).toHaveBeenCalledOnce();
  });

  it("drops the initial search when unmounted before it runs", async () => {
    vi.useFakeTimers();
    const searchCallback = vi.fn().mockResolvedValue([]);
    const { unmount } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true
    });
    unmount();
    await vi.advanceTimersByTimeAsync(600);
    expect(searchCallback).not.toHaveBeenCalled();
  });

  it("does not report a search that settles after unmount", async () => {
    vi.useFakeTimers();
    const onCount = vi.fn();
    let resolveSearch: (value: unknown[]) => void = () => {};
    const searchCallback = vi.fn(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveSearch = resolve;
        })
    );
    const { unmount } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true,
      onCount
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(searchCallback).toHaveBeenCalledOnce();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    resolveSearch([{ id: "node:a", label: "Late result" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(onCount).not.toHaveBeenCalled();
  });

  it("does not report a search that never settles after unmount", async () => {
    vi.useFakeTimers();
    const onCount = vi.fn();
    const searchCallback = vi.fn(() => new Promise(() => {}));
    const { unmount } = render(SearchResultsPopover, {
      searchCallback,
      isAlwaysShowSearchFeedback: true,
      onCount
    });
    await vi.advanceTimersByTimeAsync(600);
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(onCount).not.toHaveBeenCalled();
  });
});

describe("SearchResultsPopover late results", () => {
  it("replaces the shown results of the same input only", async () => {
    let showLate: (results: unknown[]) => void = () => {};
    const searchCallback = vi.fn(
      async (_: string, onLateResults: typeof showLate) => {
        showLate = onLateResults;
        return [];
      }
    );
    const { component, findByText, queryByText } = render(SearchResultsPopover, {
      searchCallback,
      hasLateResults: true
    });
    await component.search("");
    await findByText("No results found");
    const showLateOfBlank = showLate;
    showLateOfBlank([{ id: "node:late", label: "Fake late record" }]);
    expect(await findByText("Fake late record")).toBeTruthy();
    expect(queryByText("No results found")).toBeNull();

    await component.search("typed");
    await findByText("No results found");
    showLateOfBlank([{ id: "node:late", label: "Fake late record" }]);
    await tick();
    expect(queryByText("Fake late record")).toBeNull();
    expect(searchCallback).toHaveBeenCalledTimes(2);
  });
});

it("requires a new selection after late results remove the highlighted item", async () => {
  let showLate: (results: unknown[]) => void = () => {};
  const searchCallback = async (_: string, onLateResults: typeof showLate) => {
    showLate = onLateResults;
    return [{ id: "node:first", label: "First choice" }];
  };
  const onSelect = vi.fn();
  const onEmptyEnter = vi.fn();
  const { component, getByText } = render(SearchResultsPopover, {
    searchCallback,
    hasLateResults: true,
    onSelect,
    onEmptyEnter
  });
  await component.search("");
  const enter = new KeyboardEvent("keyup", { key: "Enter" });
  showLate([]);
  component.keydown(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  component.keyup(enter);
  expect(onEmptyEnter).not.toHaveBeenCalled();
  const replacement = { id: "node:replacement", label: "Replacement choice" };
  showLate([replacement]);
  await tick();
  expect(getByText(replacement.label).closest(".bg-bgs2")).toBeNull();
  component.keyup(enter);
  expect(onSelect).not.toHaveBeenCalled();
  component.keydown(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  component.keyup(enter);
  expect(onSelect.mock.calls[0][0].detail.item).toEqual(replacement);
});

it("does not select a replacement from the previous query while new input is queued", async () => {
  vi.useFakeTimers();
  let showLate: (results: unknown[]) => void = () => {};
  const first = { id: "node:first", label: "First choice" };
  const replacement = { id: "node:replacement", label: "Replacement choice" };
  const matching = { id: "node:matching", label: "Matching choice" };
  const searchCallback = vi.fn()
    .mockImplementationOnce(async (_: string, onLateResults: typeof showLate) => {
      showLate = onLateResults;
      return [first];
    })
    .mockResolvedValue([matching]);
  const onSelect = vi.fn();
  const onEmptyEnter = vi.fn();
  const { component } = render(SearchResultsPopover, {
    searchCallback,
    hasLateResults: true,
    onSelect,
    onEmptyEnter
  });
  await component.search("");
  showLate([replacement]);
  const input = document.createElement("input");
  input.value = "match";
  component.queueSearch(input.value);
  const enter = new KeyboardEvent("keyup", { key: "Enter" });
  Object.defineProperty(enter, "target", { value: input });

  component.keyup(enter);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onEmptyEnter).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(500);
  component.keyup(enter);
  expect(onSelect.mock.calls[0][0].detail.item).toEqual(matching);
});

it("reports a queued search during empty Enter before the callback starts", async () => {
  vi.useFakeTimers();
  const searchCallback = vi.fn().mockResolvedValue([]);
  const onEmptyEnter = vi.fn();
  const { component } = render(SearchResultsPopover, { searchCallback, onEmptyEnter });
  await component.search("");
  const input = document.createElement("input");
  input.value = "@";
  component.queueSearch(input.value);
  const enter = new KeyboardEvent("keyup", { key: "Enter" });
  Object.defineProperty(enter, "target", { value: input });
  component.keyup(enter);
  expect(searchCallback).toHaveBeenCalledOnce();
  expect(onEmptyEnter.mock.calls[0][0].detail).toMatchObject({
    value: "@",
    isSearchInProgress: true
  });
});

it.each(["ArrowDown", "ArrowUp"])(
  "ignores %s while the list is empty and selects the late result on Enter",
  async (key) => {
    let showLate: (results: unknown[]) => void = () => {};
    const searchCallback = async (_: string, onLateResults: typeof showLate) => {
      showLate = onLateResults;
      return [];
    };
    const onSelect = vi.fn();
    const { component } = render(SearchResultsPopover, {
      searchCallback,
      hasLateResults: true,
      onSelect
    });
    await component.search("");
    component.keydown(new KeyboardEvent("keydown", { key }));
    const late = { id: "node:late", label: "Fake late record" };
    showLate([late]);
    component.keyup(new KeyboardEvent("keyup", { key: "Enter" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect.mock.calls[0][0].detail.item).toEqual(late);
  }
);

it("does nothing on Enter while no result is highlighted", async () => {
  const onSelect = vi.fn();
  const onHide = vi.fn();
  const { component } = render(SearchResultsPopover, {
    searchCallback: async () => [{ id: "node:first", label: "First choice" }],
    isPreventAutoSelectZeroIndex: true,
    onSelect,
    onHide
  });
  await component.search("");
  component.keyup(new KeyboardEvent("keyup", { key: "Enter" }));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onHide).not.toHaveBeenCalled();
});
