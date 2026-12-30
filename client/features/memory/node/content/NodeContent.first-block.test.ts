import "@tests/fixtures/match-media";
import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import { ActiveNodeStore } from "../node.store";
import NodeContent from "./NodeContent.svelte";

const { query, mutate } = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const node = { query, mutate, select: async () => emptyNote };
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) => key === "node" ? node : Reflect.get(target, key)
    })
  };
});

const emptyNote = {
  id: "node:test-first-block-note",
  contentType: NodeType.NODULAR_MARKDOWN,
  label: "Empty note",
  createdAt: new Date(0),
  mdChildOrder: []
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows the empty note editor after a refused first block order and fails a waiting Duplicate", async () => {
  class Observer {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("ResizeObserver", Observer);
  let starter: { id: string } | undefined;
  const order = Promise.withResolvers<{ ok: false }>();
  mutate.mockImplementation(({ operation, record }) => {
    if (operation === "insert") {
      starter = record;
      return { ok: true };
    }
    return order.promise;
  });
  query.mockImplementation(async ({ filters }) => ({
    data: filters.id === starter?.id && starter
      ? [starter]
      : filters.id === emptyNote.id || filters.id?.eq === emptyNote.id
        ? [emptyNote]
        : []
  }));
  const node = new ActiveNodeStore(emptyNote.id);
  await node.init({ accessMode: AccessMode.PAGE, accessPoint: ResourceAccessPoint.SELF });
  render(NodeContent, { props: { node, mdId: "first-block-test" } });
  await waitFor(() => expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
    operation: "merge",
    record: expect.objectContaining({ mdChildOrder: [starter?.id] })
  })));
  const copy = vi.fn();
  const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
  const duplicate = new ResourceActions(node.get()).duplicate(copy)[0].callback?.();
  order.resolve({ ok: false });
  await duplicate;
  expect(copy).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith("Couldn't duplicate this item");
  expect(await screen.findByRole("textbox", { name: "Markdown editor" })).toBeTruthy();
});
