import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import { configureRecordRenderer } from "@nucleum/shared-state/resources/record-renderer";

afterEach(() => vi.restoreAllMocks());

const EMPTY_TEXT = "No images found from library";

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
  const { container, queryByText } = render(CoverPickerFromLibrary);
  const loadingIcon = () => container.querySelector(".stroke-fgs1");
  await waitFor(() => expect(loadingIcon()).not.toBeNull());
  expect(queryByText(EMPTY_TEXT)).toBeNull();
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

it("ignores recent images that arrive after typing has started", async () => {
  const records = vi.fn();
  configureRecordRenderer(records as never);
  const { default: CoverPickerFromLibrary } = await import(
    "./CoverPickerFromLibrary.svelte"
  );
  let finishLoad = () => {};
  const load = new Promise<void>((resolve) => {
    finishLoad = resolve;
  });
  vi.spyOn(recentsStore, "ensureLoaded").mockReturnValue(load);
  vi.spyOn(recentsStore, "resolve").mockReturnValue([
    { id: "node:fake-image", contentType: NodeType.IMAGE }
  ]);
  const { container, queryByText } = render(CoverPickerFromLibrary);
  await fireEvent.input(container.querySelector("input")!, {
    target: { value: "typed" }
  });
  finishLoad();
  await load;
  await tick();
  await tick();

  expect(records).not.toHaveBeenCalled();
  expect(container.querySelector(".stroke-fgs1")).not.toBeNull();
  expect(queryByText(EMPTY_TEXT)).toBeNull();
});

it("shows the empty text only after the load ends and hides it while typing", async () => {
  configureRecordRenderer(vi.fn() as never);
  const { default: CoverPickerFromLibrary } = await import(
    "./CoverPickerFromLibrary.svelte"
  );
  vi.spyOn(recentsStore, "ensureLoaded").mockResolvedValue();
  vi.spyOn(recentsStore, "resolve").mockReturnValue([]);
  const { container, findByText, queryByText } = render(CoverPickerFromLibrary);
  await findByText(EMPTY_TEXT);
  expect(container.querySelector(".stroke-fgs1")).toBeNull();
  await fireEvent.input(container.querySelector("input")!, {
    target: { value: "typed" }
  });
  expect(queryByText(EMPTY_TEXT)).toBeNull();
  expect(container.querySelector(".stroke-fgs1")).not.toBeNull();
});

it.each([false, true])(
  "shows recent images that arrive after the load ended, unless typing started: %s",
  async (isTyping) => {
    const records = vi.fn();
    configureRecordRenderer(records as never);
    const { default: CoverPickerFromLibrary } = await import(
      "./CoverPickerFromLibrary.svelte"
    );
    const ensureLoaded = vi
      .spyOn(recentsStore, "ensureLoaded")
      .mockResolvedValue();
    const resolve = vi.spyOn(recentsStore, "resolve").mockReturnValue([]);
    const { container, findByText, queryByText } = render(CoverPickerFromLibrary);
    await findByText(EMPTY_TEXT);
    if (isTyping) {
      await fireEvent.input(container.querySelector("input")!, {
        target: { value: "typed" }
      });
    }
    resolve.mockReturnValue([
      { id: "node:fake-image", contentType: NodeType.IMAGE }
    ]);
    ensureLoaded.mock.calls[0][0]?.();
    await tick();

    expect(records).toHaveBeenCalledTimes(isTyping ? 0 : 1);
    expect(queryByText(EMPTY_TEXT)).toBeNull();
    expect(ensureLoaded).toHaveBeenCalledOnce();
  }
);
