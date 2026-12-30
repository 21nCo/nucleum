import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { datafn } from "@nucleum/datafn/datafn.store";
import { configureRecentsHost } from "@nucleum/shared-state/resources/recent-host";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import LinkSearch from "./LinkSearch.svelte";

const { createTypedCollection, query } = vi.hoisted(() => ({
  createTypedCollection: vi.fn(),
  query: vi.fn()
}));
vi.mock("@nucleum/features/collections/collection.utils", async (original) => ({
  ...(await original<object>()),
  createTypedCollection
}));
vi.mock("@nucleum/datafn/datafn.store", async (original) => {
  const actual = await original<{ datafn: object }>();
  return {
    ...actual,
    datafn: Object.create(actual.datafn, { query: { value: query } })
  };
});

beforeEach(() => {
  createTypedCollection.mockReset();
  createTypedCollection.mockResolvedValue({ id: "collection:fake" });
  query.mockReset();
  configureRecentsHost({ resources: () => [Resource.node, Resource.collection] });
  recentsStore.reset();
});

afterEach(() => recentsStore.reset());

/** Opens the picker, waits for its first read and returns a way to press Enter. */
async function openSearch(isCollectionsLane: boolean) {
  render(LinkSearch, {
    accessPoint: ResourceAccessPoint.CAPTURE,
    isCollectionsLane
  });
  const input = screen.getByRole<HTMLInputElement>("textbox");
  const isSettled = async (reads: number) => {
    await waitFor(() => expect(query).toHaveBeenCalledTimes(reads), {
      timeout: 2000
    });
    await waitFor(() => expect(screen.queryByText("Searching...")).toBeNull());
  };
  await fireEvent.focus(input);
  return {
    input,
    isSettled,
    type: async (value: string) => {
      await fireEvent.input(input, { target: { value } });
      await fireEvent.keyUp(input, { key: value.at(-1) ?? "Backspace" });
    },
    enter: () => fireEvent.keyUp(input, { key: "Enter" })
  };
}

it.each([{ isCollectionsLane: false }, { isCollectionsLane: true }])(
  "creates nothing on Enter for a bare @ until a read has succeeded (lane: $isCollectionsLane)",
  async ({ isCollectionsLane }) => {
    query.mockRejectedValue(new Error("Test read failed"));
    const { input, isSettled, type, enter } = await openSearch(isCollectionsLane);
    await isSettled(1);
    await type("@");
    await isSettled(2);
    await enter();
    expect(createTypedCollection).not.toHaveBeenCalled();
    expect(input.value).toBe("@");

    query.mockResolvedValue([{ data: [] }, { data: [] }]);
    await type("");
    await isSettled(3);
    await type("@");
    await waitFor(
      async () => {
        await enter();
        expect(createTypedCollection).toHaveBeenCalledOnce();
      },
      { timeout: 2000 }
    );
  }
);

it("creates a named collection on Enter after a failed read", async () => {
  query.mockRejectedValue(new Error("Test read failed"));
  const { isSettled, type, enter } = await openSearch(false);
  await isSettled(1);
  await type("@Fake collection");
  await enter();
  expect(createTypedCollection).toHaveBeenCalledExactlyOnceWith(
    "Fake collection",
    expect.anything()
  );
});

it.each([
  { value: "@", isCollectionsLane: false },
  { value: "@ ", isCollectionsLane: false },
  { value: "@ ", isCollectionsLane: true },
  { value: "  ", isCollectionsLane: true }
])(
  "creates nothing on Enter for $value while the first read still runs (lane: $isCollectionsLane)",
  async ({ value, isCollectionsLane }) => {
    query.mockReturnValue(new Promise(() => {}));
    const typedQuery = vi.fn().mockResolvedValue({ data: [] });
    const table = vi
      .spyOn(datafn, "table")
      .mockReturnValue({ query: typedQuery } as never);
    try {
      const { input, type, enter } = await openSearch(isCollectionsLane);
      await waitFor(() => expect(query).toHaveBeenCalledOnce());
      vi.useFakeTimers();
      await type(value);
      await vi.advanceTimersByTimeAsync(600);
      await enter();
      expect(createTypedCollection).not.toHaveBeenCalled();
      expect(input.value).toBe(value);
      expect(typedQuery).not.toHaveBeenCalled();
      expect(screen.getByText("Searching...")).toBeTruthy();
    } finally {
      vi.useRealTimers();
      table.mockRestore();
    }
  }
);
