import { stubCommandBarBrowser } from "./CommandBar.test.browser";
import { fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pick = vi.hoisted(() => ({
  action: "test-pick",
  type: "SEARCH_CMD",
  label: "Pick",
  searchActionParams: {
    placeholder: "Pick an item",
    emptyMessage: "Nothing to pick",
    searchCallback: vi.fn(),
    callback: vi.fn()
  }
}));

vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    resolveAction: (slug: string) => (slug === pick.action ? pick : null),
    runAction: vi.fn()
  })
}));
vi.mock("@nucleum/shared-state/shortcuts/shortcuts.store", () => ({
  keyboardShortcuts: {
    resolveShortcut: () => ({ shortcut: undefined, modifiers: [] }),
    subscribe: (run: (value: unknown) => void) => {
      run({});
      return () => undefined;
    }
  }
}));

import { ActionType } from "@nucleum/client/config/action.type";
import CommandBar from "./CommandBar.svelte";

const { searchCallback, callback } = pick.searchActionParams;
const searching = "searching...";
const item = (name: string) => ({ id: `collection:${name}`, label: name });

/** Opens the picker and returns helpers that type, press keys and pass time. */
async function openPicker() {
  const bar = render(CommandBar, {
    command: pick.action,
    commandType: ActionType.SEARCH_CMD
  });
  await tick();
  const input = bar.getByTestId("command-bar-input");
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await tick();
  };
  return {
    ...bar,
    wait,
    type: (value: string) => fireEvent.input(input, { target: { value } }),
    press: async (key: string) => {
      await fireEvent.keyDown(input, { key });
      await wait(0);
    }
  };
}

type HeldSearch = {
  resolve: (results: unknown[]) => void;
  reject: (error: Error) => void;
};

/** Makes each search wait until the test answers it by its text. */
function holdSearches() {
  const held = new Map<string, HeldSearch>();
  searchCallback.mockImplementation(
    (text: string) =>
      new Promise<unknown[]>((resolve, reject) => {
        held.set(text, { resolve, reject });
      })
  );
  return (text: string) => held.get(text)!;
}

describe("search action results while the text changes", () => {
  beforeAll(stubCommandBarBrowser);
  beforeEach(() => {
    vi.useFakeTimers();
    searchCallback.mockImplementation(async (text: string) => [
      item(text || "first"),
      item(`${text || "first"} second`)
    ]);
  });
  afterEach(() => {
    vi.useRealTimers();
    searchCallback.mockReset();
    callback.mockReset();
  });

  it("searches after the wait and selects the highlighted result with Enter", async () => {
    const bar = await openPicker();
    await bar.type("work");
    await bar.wait(500);
    expect(searchCallback).toHaveBeenCalledExactlyOnceWith("work", undefined);
    expect(bar.queryAllByText(searching)).toHaveLength(0);

    await bar.press("ArrowDown");
    await bar.press("Enter");
    expect(callback).toHaveBeenCalledExactlyOnceWith(item("work second"), undefined);
  });

  it("selects nothing with Enter until the changed text has been searched", async () => {
    const bar = await openPicker();
    await bar.wait(500);
    expect(bar.queryAllByText("first")).not.toHaveLength(0);

    await bar.type("work");
    expect(bar.queryAllByText("first")).toHaveLength(0);
    expect(bar.queryAllByText(searching)).not.toHaveLength(0);
    expect(bar.queryAllByText("Nothing to pick")).toHaveLength(0);
    await bar.wait(499);
    await bar.press("Enter");
    expect(callback).not.toHaveBeenCalled();

    await bar.wait(1);
    await bar.press("Enter");
    expect(callback).toHaveBeenCalledExactlyOnceWith(item("work"), undefined);
  });

  it.each([
    { reply: "a late reply", settle: (old: HeldSearch) => old.resolve([item("old")]) },
    { reply: "a late failure", settle: (old: HeldSearch) => old.reject(new Error("Test search failed")) }
  ])("ignores $reply of an older search", async ({ settle }) => {
    const search = holdSearches();
    const bar = await openPicker();
    await bar.type("old");
    await bar.wait(500);
    await bar.type("new");
    await bar.wait(500);

    settle(search("old"));
    await bar.wait(0);
    expect(bar.queryAllByText(searching)).not.toHaveLength(0);
    expect(bar.queryAllByText("old")).toHaveLength(0);

    search("new").resolve([item("new")]);
    await bar.wait(0);
    expect(bar.queryAllByText("new")).not.toHaveLength(0);
    expect(bar.queryAllByText(searching)).toHaveLength(0);
  });

  it("keeps the newer results when the older reply comes last", async () => {
    const search = holdSearches();
    const bar = await openPicker();
    await bar.type("old");
    await bar.wait(500);
    await bar.type("new");
    await bar.wait(500);
    search("new").resolve([item("new")]);
    await bar.wait(0);
    search("old").resolve([item("old")]);
    await bar.wait(0);

    expect(bar.queryAllByText("old")).toHaveLength(0);
    await bar.press("Enter");
    expect(callback).toHaveBeenCalledExactlyOnceWith(item("new"), undefined);
  });

  it("stops searching after an error", async () => {
    searchCallback.mockRejectedValue(new Error("Test search failed"));
    const bar = await openPicker();
    await bar.wait(500);
    expect(bar.queryAllByText(searching)).toHaveLength(0);
    expect(bar.queryAllByText("Nothing to pick")).not.toHaveLength(0);
  });

  it("drops a waiting search when the bar closes", async () => {
    const bar = await openPicker();
    bar.unmount();
    await bar.wait(500);
    expect(searchCallback).not.toHaveBeenCalled();
  });
});
