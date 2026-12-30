import { cleanup, render } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import { PropertyType } from "./property.type";
import CollectionItemThumbnailProperties from "./CollectionItemThumbnailProperties.svelte";

const { editor, writes } = vi.hoisted(() => ({
  editor: { change: undefined as ((event: CustomEvent<string>) => Promise<unknown>) | undefined },
  writes: vi.fn()
}));

vi.mock("@nucleum/datafn/datafn.store", async (original) => {
  const actual = await original<typeof import("@nucleum/datafn/datafn.store")>();
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) => key === "table" ? () => ({ mutate: writes }) : Reflect.get(target, key)
    })
  };
});

vi.mock("./PropertyItem.svelte", () => ({
  default: (_anchor: Node, props: { onChange: typeof editor.change }) => {
    editor.change = props.onChange;
  }
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("copies after a superseding thumbnail property save succeeds", async () => {
  let supersede = () => {};
  let saveLatest = () => {};
  writes.mockReset()
    .mockImplementationOnce(() => new Promise((resolve) => {
      supersede = () => resolve(undefined as never);
    }))
    .mockImplementationOnce(() => new Promise((resolve) => {
      saveLatest = () => resolve({} as never);
    }));
  const item = { id: "node:test-thumbnail", createdAt: new Date(0), updatedAt: new Date(0) };
  render(CollectionItemThumbnailProperties, {
    props: { item, properties: [{ id: "property:test-thumbnail", label: "Mood", type: PropertyType.TEXT }] }
  });
  const first = editor.change?.(new CustomEvent("change", { detail: "First" }));
  const latest = editor.change?.(new CustomEvent("change", { detail: "Latest" }));
  expect(writes).toHaveBeenCalledTimes(2);
  const copy = vi.fn(async () => {});
  const pending = new ResourceActions(item).duplicate(copy)[0].callback?.();
  supersede();
  saveLatest();
  await Promise.allSettled([first, latest, pending]);
  expect(copy).toHaveBeenCalledOnce();
});
