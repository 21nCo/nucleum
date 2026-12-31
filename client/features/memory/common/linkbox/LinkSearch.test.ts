import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import LinkSearch from "./LinkSearch.svelte";

const { createTypedCollection } = vi.hoisted(() => ({
  createTypedCollection: vi.fn()
}));
vi.mock("@nucleum/features/collections/collection.utils", async (original) => ({
  ...(await original<object>()),
  createTypedCollection
}));

let finishLoad = () => {};

beforeEach(() => {
  createTypedCollection.mockReset();
  createTypedCollection.mockResolvedValue({ id: "collection:fake" });
  recentsStore.reset();
  vi.spyOn(recentsStore, "ensureLoaded").mockReturnValue(
    new Promise<void>((resolve) => {
      finishLoad = resolve;
    })
  );
});

async function openSearch(isCollectionsLane: boolean) {
  render(LinkSearch, {
    accessPoint: ResourceAccessPoint.CAPTURE,
    isCollectionsLane
  });
  const input = screen.getByRole<HTMLInputElement>("textbox");
  await fireEvent.focus(input);
  await screen.findByText("Searching...");
  return {
    input,
    enter: async (value: string) => {
      await fireEvent.input(input, { target: { value } });
      await fireEvent.keyUp(input, { key: "Enter" });
    }
  };
}

it.each([
  { value: "@", isCollectionsLane: false },
  { value: "@", isCollectionsLane: true },
  { value: "@ ", isCollectionsLane: true },
  { value: " ", isCollectionsLane: true }
])(
  "creates nothing on Enter for $value until the recents have loaded (lane: $isCollectionsLane)",
  async ({ value, isCollectionsLane }) => {
    const { input, enter } = await openSearch(isCollectionsLane);
    await enter(value);
    expect(createTypedCollection).not.toHaveBeenCalled();
    expect(input.value).toBe(value);
    expect(screen.queryByText("Creating...")).toBeNull();
    expect(screen.getByText("Searching...")).toBeTruthy();

    finishLoad();
    await waitFor(() => expect(screen.queryByText("Searching...")).toBeNull());
    await enter(value);
    expect(createTypedCollection).toHaveBeenCalledOnce();
  }
);

it("creates a named collection on Enter while the recents load", async () => {
  const { enter } = await openSearch(false);
  await enter("@Fake collection");
  expect(createTypedCollection).toHaveBeenCalledExactlyOnceWith(
    "Fake collection",
    expect.anything()
  );
});
