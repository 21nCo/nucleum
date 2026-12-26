import { beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    datafn: { table: () => ({ query }) },
    datafnRuntime: writable(null)
  };
});

import { createLibraryQuery } from "./library-query";
import { Resource } from "@nucleum/datafn/resource.enum";

function libraryQuery(isArchivedFilterSelected: boolean) {
  return createLibraryQuery({
    resource: Resource.task,
    signalResource: undefined,
    selectedSubType: "all" as any,
    isArchivedFilterSelected,
    isStarFilterSelected: false,
    isConstrainedWidth: false,
    searchQuery: ""
  });
}

describe("library record counts", () => {
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ data: [{ id: "task:1" }], count: 42 });
  });

  it("asks DataFn for a count instead of every row", async () => {
    const count = await libraryQuery(false).queryLibraryRecordCount({
      filters: {}
    });
    expect(count).toBe(42);
    const input = query.mock.calls[0][0];
    expect(input.count).toBe(true);
    expect(input.limit).toBe(1);
    expect(input.select).toEqual(["id"]);
    expect(input.metadata).toBeUndefined();
  });

  it("counts matching rows when the store reports no count", async () => {
    query
      .mockResolvedValueOnce({ data: [{ id: "task:1" }] })
      .mockResolvedValueOnce({
        data: [{ id: "task:1" }, { id: "task:2" }, { id: "task:3" }]
      });
    const count = await libraryQuery(false).queryLibraryRecordCount({
      filters: {}
    });
    expect(count).toBe(3);
    expect(query.mock.calls[1][0].count).toBeUndefined();
  });

  it.each([
    [false, undefined, 1],
    [true, 1, 2]
  ])(
    "counts matching rows only if that is still wanted (%s)",
    async (isWanted, expected, requests) => {
      query.mockResolvedValue({ data: [{ id: "task:1" }] });
      const count = await libraryQuery(false).queryLibraryRecordCount({
        filters: {},
        canCountRows: async () => isWanted
      });
      expect(count).toBe(expected);
      expect(query).toHaveBeenCalledTimes(requests);
    }
  );

  it("counts only archived records in the archived view", async () => {
    await libraryQuery(true).queryLibraryRecordCount({ filters: {} });
    const input = query.mock.calls[0][0];
    expect(input.filters).toMatchObject({ isArchived: true });
    expect(input.metadata).toEqual({ includeArchived: true });
  });
});

describe("canStarLibraryResource", () => {
  it("is true only for resources with an isStarred field", async () => {
    const { canStarLibraryResource } = await import("./library-query");
    expect(canStarLibraryResource("node")).toBe(true);
    expect(canStarLibraryResource("collection")).toBe(true);
    expect(canStarLibraryResource("event")).toBe(false);
    expect(canStarLibraryResource("task")).toBe(false);
  });
});
