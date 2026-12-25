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
