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
