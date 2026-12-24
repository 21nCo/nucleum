import { render, waitFor } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import { configureRecordRenderer } from "@nucleum/shared-state/resources/record-renderer";

afterEach(() => vi.restoreAllMocks());

it("shows the loading icon until the recent images arrive", async () => {
  const records = vi.fn();
  configureRecordRenderer(records as never);
  const { default: CoverPickerFromLibrary } = await import(
    "./CoverPickerFromLibrary.svelte"
  );
  let finishLoad = () => {};
  vi.spyOn(recentsStore, "ensureLoaded").mockReturnValue(
    new Promise<void>((resolve) => {
      finishLoad = resolve;
    })
  );
  const { container } = render(CoverPickerFromLibrary);
  const loadingIcon = () => container.querySelector(".stroke-fgs1");
  await waitFor(() => expect(loadingIcon()).not.toBeNull());
  expect(records).not.toHaveBeenCalled();

  for (const [id, contentType] of [
    ["node:fake-image", NodeType.IMAGE],
    ["node:fake-text", NodeType.NODULAR_MARKDOWN]
  ]) {
    recentsStore.add(
      { id, contentType },
      { type: Resource.node, timestamp: new Date(1000) }
    );
  }
  finishLoad();

  await waitFor(() => expect(records).toHaveBeenCalledOnce());
  expect(loadingIcon()).toBeNull();
  const shown = records.mock.calls[0][1].data as { id: string }[];
  expect(shown.map((record) => record.id)).toEqual(["node:fake-image"]);
});
