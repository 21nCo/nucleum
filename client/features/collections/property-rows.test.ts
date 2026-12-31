import "@tests/fixtures/match-media";
import { cleanup, render, screen, waitFor, within } from "@testing-library/svelte";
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
const estimate = {
  id: "property:test-number",
  label: "Estimate",
  type: PropertyType.NUMBER,
  isShowOnNodePage: true
};
const numberCases = [
  { suffix: "numeric", value: 0, shown: 0 },
  { suffix: "serialized", value: "0", shown: 0 },
  { suffix: "missing", value: undefined, shown: null },
  { suffix: "invalid", value: "invalid", shown: null }
].map(({ suffix, value, shown }) => ({
  suffix,
  shown,
  record: {
    id: `node:test-number-${suffix}`,
    label: "Test estimate",
    propertyValues: [{ ...estimate, $relation_metadata: { collectionId, value } }]
  }
}));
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
  for (const { record } of numberCases) server.records.set(record.id, record);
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

const rating = { id: "property:test-rating", label: "Rating", type: PropertyType.RATING };
const checked = { id: "property:test-checked", label: "Checked", type: PropertyType.CHECKBOX };

it.each([
  { property: status, from: "todo", to: "doing" },
  { property: rating, from: 2, to: 3 },
  { property: checked, from: true, to: false },
  { property: checked, from: false, to: true }
])("saves $property.label from $from to $to and preserves the other property", async ({ property, from, to }) => {
  datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
  const reloaded = {
    ...note,
    propertyValues: [
      { ...property, $relation_metadata: { collectionId, value: from } },
      propertyValues[1]
    ]
  };
  server.records.set(note.id, reloaded);
  const collection = new ActiveCollectionStore(collectionId);
  collection.set({ id: collectionId, properties: [property, remark] } as never);
  expect(await collection.selectItem(note.id)).toMatchObject({ id: note.id });
  render(BoardView, {
    props: { collection, view: { groupBy: property.id }, data: [reloaded] } as never
  });

  await mocks.drop!(new CustomEvent("dropItem", {
    detail: { item: resourceIdToElementId("item", note.id), group: to }
  }));

  await waitFor(() => expect(server.mutations()).toHaveLength(1), { timeout: 4_000 });
  expect(server.mutations().flat()[0].relations.propertyValues).toMatchObject([
    { $ref: remark.id, collectionId, value: "Stored remark" },
    { $ref: property.id, collectionId, value: to }
  ]);
  expect(server.records.get(note.id)?.properties).toEqual({
    [remark.id]: "Stored remark",
    [property.id]: to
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

it.each(numberCases)("shows a $suffix Number property as $shown in the pane and thumbnail", async ({ record, shown }) => {
  const state = writable({
    ...record,
    propertyValues: [],
    types: [{ id: collectionId, properties: [estimate] }],
    isInReadOnlyMode: false
  });
  const pane = render(PropertiesPane, {
    props: { item: { ...state, id: record.id }, resource: Resource.node, isVisibleProps: true } as never
  });
  const thumbnail = render(GoalThumbnail, {
    props: {
      item: { ...goal, propertyValues: normalizePropertyRows(record.propertyValues) },
      accessPointId: collectionId,
      visibleProps: [estimate]
    } as never
  });

  await waitFor(() => {
    expect(within(pane.container).getByRole("spinbutton")).toHaveValue(shown);
    expect(within(thumbnail.container).getByRole("spinbutton")).toHaveValue(shown);
  });
  state.update((current) => ({ ...current, isInReadOnlyMode: true }));
  expect(await within(pane.container).findByRole("button", {
    name: shown === null ? "N/A" : String(shown),
    exact: true
  })).toBeVisible();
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
