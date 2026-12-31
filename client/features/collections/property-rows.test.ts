import "@tests/fixtures/match-media";
import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { datafnRuntime, destroyNucleumDatafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resourceIdToElementId } from "@nucleum/datafn/resource.utils";
import { createDirectServer, openDirectDatafn } from "../../../tests/fixtures/direct-datafn";
import { ActiveCollectionStore, collectionItemsStore } from "./collection.store";
import {
  calculateGroupingCounts,
  filterCollectionItemsByTab,
  filterNodesByPropertyValue,
  normalizePropertyRows,
  UNASSIGNED_VALUE
} from "./collection.utils";
import type { ICollectionItem } from "./collection.type";
import { PropertyType } from "./properties/property.type";
import BoardView from "./boardView/BoardView.svelte";
import PropertiesPane from "./properties/PropertiesPane.svelte";
import GoalThumbnail from "../focus/goals/thumbnail/GoalThumbnail.svelte";

const mocks = vi.hoisted(() => ({
  drop: undefined as undefined | ((event: CustomEvent) => Promise<void>)
}));

vi.mock("./boardView/BoardPane.svelte", () => ({
  default: (_anchor: unknown, props: { onDropItem: typeof mocks.drop }) => {
    mocks.drop = props.onDropItem;
  }
}));

const collectionId = "collection:test-collection";
const status = {
  id: "property:test-status",
  label: "Status",
  type: PropertyType.SINGLE_SELECT,
  config: { options: [{ id: "todo", label: "To do" }, { id: "doing", label: "Doing" }] }
};
const remark = {
  id: "property:test-remark",
  label: "Remark",
  type: PropertyType.TEXT,
  isShowOnNodePage: true
};
const propertyValues = [
  { ...status, $relation_metadata: { collectionId, value: "todo" } },
  { ...remark, $relation_metadata: { collectionId, value: "Stored remark" } }
];
const note = { id: "node:testnote", label: "Test note", propertyValues };
const goal = { id: "objective:test-goal", label: "Test goal", propertyValues };

let server: ReturnType<typeof createDirectServer>;

beforeEach(async () => {
  mocks.drop = undefined;
  server = createDirectServer();
  server.records.set(note.id, note);
  server.records.set(goal.id, goal);
  await openDirectDatafn();
});

afterEach(async () => {
  cleanup();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

it("normalizes mixed expanded, link and flat rows without losing falsy values", () => {
  const flat = { id: "property:test-flat", collectionId, value: false };
  const rows = normalizePropertyRows([
    propertyValues[1],
    flat,
    { to: "property:test-link", collectionId, value: "" },
    { id: "property:test-number", $relation_metadata: { collectionId, value: 0 } },
    { id: "property:test-empty", value: "definition", $relation_metadata: { collectionId } },
    null,
    { label: "No ID" }
  ]);
  expect(rows).toEqual([
    { id: remark.id, collectionId, value: "Stored remark" },
    flat,
    { id: "property:test-link", collectionId, value: "" },
    { id: "property:test-number", collectionId, value: 0 },
    { id: "property:test-empty", collectionId, value: null }
  ]);
  expect(rows[1]).toBe(flat);
  expect(normalizePropertyRows(undefined)).toEqual([]);
});

it.each([false, 0, ""])("keeps explicit %j distinct from an unassigned value", (value) => {
  const items = [
    { ...note, propertyValues: normalizePropertyRows([{ id: status.id, $relation_metadata: { value } }]) },
    { ...note, id: "node:test-unassigned", propertyValues: normalizePropertyRows([{ id: status.id }]) }
  ] as ICollectionItem[];
  expect(calculateGroupingCounts(items, status.id).get(String(value))).toBe(1);
  expect(filterNodesByPropertyValue(items, status.id, value)).toEqual([items[0]]);
  expect(filterNodesByPropertyValue(items, status.id, UNASSIGNED_VALUE)).toEqual([items[1]]);
});

it("preserves the second stored property in a board move that writes every value", async () => {
  datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
  const collection = new ActiveCollectionStore(collectionId);
  collection.set({ id: collectionId, properties: [status, remark] } as never);
  expect(await collection.selectItem(note.id)).toMatchObject({ id: note.id });
  render(BoardView, {
    props: { collection, view: { groupBy: status.id }, data: [note] } as never
  });

  await mocks.drop!(new CustomEvent("dropItem", {
    detail: { item: resourceIdToElementId("item", note.id), group: "doing" }
  }));

  await waitFor(() => expect(server.mutations()).toHaveLength(1), { timeout: 4_000 });
  expect(server.mutations().flat()[0].relations.propertyValues).toMatchObject([
    { $ref: remark.id, collectionId, value: "Stored remark" },
    { $ref: status.id, collectionId, value: "doing" }
  ]);
  expect(server.records.get(note.id)?.properties).toEqual({
    [remark.id]: "Stored remark",
    [status.id]: "doing"
  });
});

it("shows the stored property in the pane and sends no save when left untouched", async () => {
  const state = { ...note, propertyValues: [], types: [{ id: collectionId, properties: [remark] }] };
  const pane = render(PropertiesPane, {
    props: { item: { ...writable(state), id: note.id }, resource: Resource.node, isVisibleProps: true } as never
  });

  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("Stored remark"));
  pane.unmount();
  expect(server.mutations()).toHaveLength(0);
});

it("counts, groups and tabs stored properties and renders them in a goal thumbnail", async () => {
  const store = collectionItemsStore(collectionId, Resource.objective)!;
  let items: Parameters<typeof calculateGroupingCounts>[0] = [];
  const unsubscribe = store.subscribe(({ data }) => (items = data));
  try {
    await waitFor(() => expect(items.map(({ id }) => id)).toEqual([goal.id]));
    expect(calculateGroupingCounts(items, status.id).get("todo")).toBe(1);
    expect(filterNodesByPropertyValue(items, status.id, "todo")).toEqual(items);
    expect(filterCollectionItemsByTab(items, status.id, "todo")).toEqual(items);
    expect(filterCollectionItemsByTab(items, status.id, "doing")).toEqual([]);

    render(GoalThumbnail, {
      props: { item: items[0], accessPointId: collectionId, visibleProps: [remark] } as never
    });
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("Stored remark"));
  } finally {
    unsubscribe();
  }
});
