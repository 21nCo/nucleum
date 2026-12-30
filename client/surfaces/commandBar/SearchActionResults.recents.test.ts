import { render, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import type { IAction } from "@nucleum/shared-state/commands/action.type";
import SearchActionResults from "./SearchActionResults.svelte";

Element.prototype.scrollIntoView ??= () => {};

type Result = { id: string; label: string };

it.each(["before", "after"])(
  "keeps recents of the empty input out when they arrive %s the typed matches",
  async (arrival) => {
    let finishRecents: (results: Result[]) => void = () => {};
    const recents = new Promise<Result[]>((resolve) => {
      finishRecents = resolve;
    });
    const showRecents = async () => {
      finishRecents([{ id: "node:recent", label: "Fake recent record" }]);
      await recents;
      await tick();
      expect(screen.queryAllByText("Fake recent record")).toEqual([]);
    };
    const searchCallback = vi.fn((query: string) =>
      query
        ? Promise.resolve([{ id: "node:typed", label: "Fake typed match" }])
        : recents
    );
    const callback = vi.fn();
    const action = {
      searchActionParams: { searchCallback, callback }
    } as unknown as IAction;
    const { component, rerender } = render(SearchActionResults, {
      action,
      search: ""
    });
    await waitFor(() => expect(searchCallback).toHaveBeenCalledOnce(), {
      timeout: 2000
    });

    await rerender({ search: "typed" });
    if (arrival === "before") await showRecents();
    await waitFor(
      () => expect(screen.queryAllByText("Fake typed match")).not.toEqual([]),
      { timeout: 2000 }
    );
    if (arrival === "after") await showRecents();
    await component.select();
    expect(callback.mock.calls[0][0].id).toBe("node:typed");
  }
);

it("shows late results of the shown input, keeps the selection and ignores older ones", async () => {
  Element.prototype.animate ??= (() => ({
    cancel: () => {},
    currentTime: 0,
    onfinish: null
  })) as unknown as Element["animate"];
  const fake = (name: string) => ({ id: `node:${name}`, label: `Fake ${name}` });
  let showLate: (results: Result[]) => void = () => {};
  const searchCallback = vi.fn(
    async (query: string, _: unknown, onLateResults: typeof showLate) => {
      if (query) return [fake("typed")];
      showLate = onLateResults;
      return [fake("first"), fake("second")];
    }
  );
  const callback = vi.fn();
  const action = {
    searchActionParams: { searchCallback, callback }
  } as unknown as IAction;
  const { component, rerender } = render(SearchActionResults, {
    action,
    search: ""
  });
  const isShown = (name: string) =>
    screen.queryAllByText(`Fake ${name}`).length > 0;
  await waitFor(() => expect(isShown("second")).toBe(true), { timeout: 2000 });
  component.moveSelection("down");
  showLate([fake("late"), fake("first"), fake("second")]);
  await tick();
  expect(isShown("late")).toBe(true);
  await component.select();
  expect(callback.mock.calls[0][0].id).toBe("node:second");

  await rerender({ search: "typed" });
  await waitFor(() => expect(isShown("typed")).toBe(true), { timeout: 2000 });
  showLate([fake("late")]);
  await tick();
  expect(isShown("late")).toBe(false);
});

it("ignores Enter while results load or after a late answer drops the highlight", async () => {
  let showLate: (results: Result[]) => void = () => {};
  let finish: (results: Result[]) => void = () => {};
  const searchCallback = vi.fn((_: string, __: unknown, onLateResults: typeof showLate) => {
    showLate = onLateResults;
    return new Promise<Result[]>((resolve) => { finish = resolve; });
  });
  const callback = vi.fn();
  const action = { searchActionParams: { searchCallback, callback } } as unknown as IAction;
  const { component } = render(SearchActionResults, { action });
  await waitFor(() => expect(searchCallback).toHaveBeenCalledOnce(), { timeout: 2000 });
  await expect(component.select()).resolves.toBeUndefined();
  finish([{ id: "node:first", label: "First choice" }]);
  await screen.findAllByText("First choice");
  const replacement = { id: "node:replacement", label: "Replacement choice" };
  showLate([]);
  component.moveSelection("down");
  showLate([replacement]);
  await component.select();
  expect(callback).not.toHaveBeenCalled();
  component.moveSelection("down");
  await component.select();
  expect(callback).toHaveBeenCalledWith(replacement, undefined);
});

it.each(["up", "down"] as const)(
  "highlights the first late result after an arrow %s in the empty list",
  async (direction) => {
    let showLate: (results: Result[]) => void = () => {};
    const searchCallback = vi.fn(
      async (_: string, __: unknown, onLateResults: typeof showLate) => {
        showLate = onLateResults;
        return [];
      }
    );
    const callback = vi.fn();
    const action = {
      searchActionParams: { searchCallback, callback }
    } as unknown as IAction;
    const { component } = render(SearchActionResults, { action });
    await screen.findByText("No matches found!", undefined, { timeout: 2000 });
    component.moveSelection(direction);
    const late = { id: "node:late", label: "Fake late record" };
    showLate([late, { id: "node:other", label: "Fake other record" }]);
    await tick();
    await component.select();
    expect(callback).toHaveBeenCalledExactlyOnceWith(late, undefined);
  }
);
