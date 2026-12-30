import { afterEach, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import { queryLinkingSearchResults } from "./link-search";

afterEach(() => vi.restoreAllMocks());

it("gives a blank search the late recents with the same filters", async () => {
  const ensureLoaded = vi
    .spyOn(recentsStore, "ensureLoaded")
    .mockResolvedValue();
  recentsStore.reset();
  const onLateResults = vi.fn();
  const params = { resource: Resource.node, exclude: ["node:fake-excluded"] };
  expect(await queryLinkingSearchResults("", params, onLateResults)).toEqual([]);

  for (const id of ["node:fake-late", "node:fake-excluded"]) {
    recentsStore.add(
      { id },
      { type: Resource.node, timestamp: new Date(1000) }
    );
  }
  expect(onLateResults).not.toHaveBeenCalled();
  ensureLoaded.mock.calls[0][0]?.();
  expect(onLateResults).toHaveBeenCalledExactlyOnceWith([
    { id: "node:fake-late" }
  ]);
});
