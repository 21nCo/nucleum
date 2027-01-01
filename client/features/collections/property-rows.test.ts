import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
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
  resolveOptionsForGrouping,
  UNASSIGNED_VALUE
} from "./collection.utils";
import type { ICollectionItem } from "./collection.type";
import { type IProperty, PropertyType, UniversalPropertyType } from "./properties/property.type";
import BoardView from "./boardView/BoardView.svelte";
import PropertiesListView from "./properties/PropertiesListView.svelte";
import PropertiesPane from "./properties/PropertiesPane.svelte";
import Rating from "./properties/ratingProperty/Rating.svelte";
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
const propertyValues = [
  { ...status, $relation_metadata: { collectionId, value: "todo" } },
  { ...remark, $relation_metadata: { collectionId, value: "Stored remark" } }
];
const note = { id: "node:testnote", label: "Test note", propertyValues };
const goal = { id: "objective:test-goal", label: "Test goal", collections: [collectionId], propertyValues };
const rating = { id: "property:test-rating", label: "Rating", type: PropertyType.RATING };
const tenPointRating = {
  ...rating,
  type: PropertyType.RATING,
  createdAt: 0,
  updatedAt: 0,
  config: { avatar: "star", scale: 10 }
} satisfies IProperty;
const visibleRating = { ...tenPointRating, isShowOnNodePage: true };
const numericFieldCases = [
  { property: estimate, suffix: "numeric", value: 0, shown: 0, locked: "0" },
  { property: estimate, suffix: "serialized", value: "0", shown: 0, locked: "0" },
  { property: estimate, suffix: "missing", value: undefined, shown: null, locked: "N/A" },
  { property: estimate, suffix: "invalid", value: "invalid", shown: null, locked: "N/A" },
  { property: visibleRating, suffix: "cleared", value: null, shown: null, locked: "N/A" },
  { property: visibleRating, suffix: "missing", value: undefined, shown: null, locked: "N/A" },
  { property: visibleRating, suffix: "zero", value: 0, shown: 0, locked: "0 / 10" }
].map(({ property, suffix, value, shown, locked }) => ({
  property,
  suffix,
  shown,
  locked,
  record: {
    id: `node:test-${property.type}-${suffix}`,
    label: `Test ${property.label}`,
    propertyValues: [{ ...property, $relation_metadata: { collectionId, value } }]
  }
}));
const checked = { id: "property:test-checked", label: "Checked", type: PropertyType.CHECKBOX };
const multi = { ...status, id: "property:test-multi", type: PropertyType.MULTI_SELECT };
const languages = {
  id: "property:test-language",
  label: "Languages",
  type: PropertyType.UNIVERSAL,
  config: { type: UniversalPropertyType.LANGUAGE, isMultiSelect: true }
};
const lockedCases = [
  { suffix: "unchecked", property: checked, value: false, shown: "false" },
  { suffix: "checked", property: checked, value: true, shown: "true" },
  { suffix: "missing", property: checked, value: undefined, shown: "N/A" },
  { suffix: "multi", property: multi, value: ["todo", "doing"], shown: "To do, Doing" },
  { suffix: "language", property: languages, value: ["en", "fr"], shown: "English, French" }
].map(({ suffix, property, value, shown }) => ({
  property: { ...property, isShowOnNodePage: true },
  shown,
  record: {
    id: `node:test-locked-${suffix}`,
    label: "Locked property test",
    propertyValues: [{ ...property, $relation_metadata: { collectionId, value } }]
  }
}));

let server: ReturnType<typeof createDirectServer>;

/** Applies collection membership and property expansion for the scoped read regressions. */
function serveProjectedRows(
  resource: Resource,
  records: { id: string; label: string; collections?: string[]; propertyValues: typeof propertyValues }[]
) {
  server.intercept = ({ endpoint, body }) => {
    const queries = [body].flat();
    if (endpoint !== "query" || !queries.every((query) => query.resource === resource)) return;
    const results = queries.map(({ filters, select }) => {
      const memberOf = filters?.collections?.$any?.id;
      const data = records
        .filter((record) => !filters?.id || filters.id === record.id)
        .filter((record) => !memberOf || record.collections?.includes(memberOf))
        .map(({ propertyValues, ...record }) =>
          select?.includes("propertyValues.*#") ? { ...record, propertyValues } : record
        );
      return { data, nextCursor: null };
    });
    return Response.json({ ok: true, result: Array.isArray(body) ? results : results[0] });
  };
}

beforeEach(async () => {
  mocks.drop = undefined;
  server = createDirectServer();
  server.records.set(note.id, note);
  server.records.set(goal.id, goal);
  for (const { record } of [...numericFieldCases, ...lockedCases]) server.records.set(record.id, record);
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

it("groups and tabs stored ratings using their configured scale", () => {
  const items = [10, 7, 0, null].map((value) => ({
    ...note,
    id: `node:test-rating-${value}`,
    propertyValues: normalizePropertyRows([
      { ...tenPointRating, $relation_metadata: { collectionId, value } }
    ])
  })) as ICollectionItem[];
  const counts = calculateGroupingCounts(items, rating.id);

  const groups = resolveOptionsForGrouping(rating.id, [tenPointRating], counts, { isBoardView: true });
  expect(groups.map(({ value }) => value)).toEqual([UNASSIGNED_VALUE, 0, 7, 10]);
  expect(groups.map(({ value }) => filterNodesByPropertyValue(items, rating.id, value))).toEqual(
    [[items[3]], [items[2]], [items[1]], [items[0]]]
  );

  const tabs = resolveOptionsForGrouping(rating.id, [tenPointRating], counts);
  expect(tabs.map(({ label }) => label)).toEqual(["0", "7", "10"]);
  expect(tabs.map(({ value }) => filterCollectionItemsByTab(items, rating.id, String(value)))).toEqual(
    [[items[2]], [items[1]], [items[0]]]
  );
});

it.each([
  { previousRating: 5, newScale: 3 },
  { previousRating: 10, newScale: 5 },
  { previousRating: 12, newScale: 3 }
])("keeps stored rating $previousRating grouped when the scale drops to $newScale", ({ previousRating, newScale }) => {
  const property = { ...tenPointRating, config: { ...tenPointRating.config, scale: newScale } };
  const items = [{
    ...note,
    propertyValues: [{ id: rating.id, collectionId, value: previousRating }]
  }] as ICollectionItem[];
  const counts = calculateGroupingCounts(items, rating.id);
  const groups = resolveOptionsForGrouping(rating.id, [property], counts, { isBoardView: true });
  const [tab] = resolveOptionsForGrouping(rating.id, [property], counts);

  expect(groups).toMatchObject([
    { value: UNASSIGNED_VALUE },
    { value: previousRating, label: `Rating: ${previousRating}` }
  ]);
  expect(filterNodesByPropertyValue(items, rating.id, groups[1].value)).toEqual(items);
  expect(tab).toMatchObject({ value: previousRating });
  expect(filterCollectionItemsByTab(items, rating.id, String(tab.value))).toEqual(items);
});

it.each([
  { property: status, from: "todo", to: "doing", saved: "doing" },
  { property: rating, from: 2, to: 3, saved: 3 },
  { property: tenPointRating, from: 7, to: 0, saved: 0 },
  { property: tenPointRating, from: 0, to: 7, saved: 7 },
  { property: checked, from: true, to: false, saved: false },
  { property: checked, from: false, to: true, saved: true },
  { property: rating, from: 2, to: UNASSIGNED_VALUE, saved: null },
  { property: checked, from: true, to: UNASSIGNED_VALUE, saved: null },
  { property: multi, from: ["todo"], to: UNASSIGNED_VALUE, saved: [] },
  { property: languages, from: ["en"], to: UNASSIGNED_VALUE, saved: [] },
  { property: languages, from: ["en"], to: "fr", saved: ["en", "fr"] },
  { property: multi, from: ["none"], to: "doing", saved: ["none", "doing"] },
  { property: multi, from: "todo", to: "doing", saved: ["todo", "doing"] },
  { property: languages, from: "en", to: "fr", saved: ["en", "fr"] },
  { property: multi, from: "todo", to: UNASSIGNED_VALUE, saved: [] },
  { property: multi, from: UNASSIGNED_VALUE, to: "doing", saved: ["doing"] },
  { property: multi, from: "none", to: "doing", saved: ["doing"] },
  { property: multi, from: "", to: "doing", saved: ["doing"] }
])("saves $property.label from $from to $to and preserves the other property", async ({ property, from, to, saved }) => {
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
    { $ref: property.id, collectionId, value: saved }
  ]);
  expect(server.records.get(note.id)?.properties).toEqual({
    [remark.id]: "Stored remark",
    [property.id]: saved
  });
  const reopened = await collection.selectItem(note.id);
  expect(reopened?.propertyValues).toEqual(expect.arrayContaining([
    { id: remark.id, value: "Stored remark" },
    { id: property.id, value: saved }
  ]));
  if (reopened && to === UNASSIGNED_VALUE) {
    expect(filterNodesByPropertyValue([reopened], property.id, to)).toEqual([reopened]);
  }
});

it.each([
  { slot: "group", to: "todo", saved: "todo", saves: 0 },
  { slot: "subGroup", to: "todo", saved: "todo", saves: 0 },
  { slot: "subGroup", to: "doing", saved: ["todo", "doing"], saves: 1 },
  { slot: "subGroup", to: UNASSIGNED_VALUE, saved: [], saves: 1 }
])("reads one saved text as the selected choice when its $slot moves to $to", async ({ slot, to, saved, saves }) => {
  datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
  const row = { ...multi, $relation_metadata: { collectionId, value: "todo" } };
  server.records.set(note.id, { ...note, propertyValues: [...propertyValues, row] });
  const collection = new ActiveCollectionStore(collectionId);
  collection.set({ id: collectionId, properties: [status, multi, remark] } as never);
  const card = await collection.selectItem(note.id);
  const view = slot === "group" ? { groupBy: multi.id } : { groupBy: status.id, subGroupBy: multi.id };
  render(BoardView, { props: { collection, view, data: [card] } as never });

  const detail = { item: resourceIdToElementId("item", note.id), [slot]: to };
  await mocks.drop!(new CustomEvent("dropItem", { detail }));

  expect(server.mutations()).toHaveLength(saves);
  const reopened = await collection.selectItem(note.id);
  const values = new Map(reopened?.propertyValues?.map(({ id, value }) => [id, value]));
  expect(values.get(multi.id)).toEqual(saved);
  expect(values.get(status.id)).toBe("todo");
});

it.each([
  { ratingGroup: "group", scale: 5, from: 3, to: 7, saved: false },
  { ratingGroup: "subgroup", scale: undefined, from: 3, to: 7, saved: false },
  { ratingGroup: "group", scale: 5, from: 7, to: 7, saved: true },
  { ratingGroup: "group", scale: 5, from: 7, to: 5, saved: true },
  { ratingGroup: "subgroup", scale: 5, from: 7, to: 3, saved: true }
])("saves a drop in the rating $ratingGroup from $from to $to only when allowed ($saved)", async ({ ratingGroup, scale, from, to, saved }) => {
  datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
  const property = { ...tenPointRating, config: { ...tenPointRating.config, scale } };
  const ratingIsGroup = ratingGroup === "group";
  const dropTarget = { ...goal, propertyValues: normalizePropertyRows([
    { ...property, $relation_metadata: { collectionId, value: to } },
    { ...status, $relation_metadata: { collectionId, value: "doing" } }
  ]) };
  server.records.set(note.id, {
    ...note,
    propertyValues: [
      ...propertyValues,
      { ...property, $relation_metadata: { collectionId, value: from } }
    ]
  });
  const collection = new ActiveCollectionStore(collectionId);
  collection.set({ id: collectionId, properties: [status, property, remark] } as never);
  const reloaded = await collection.selectItem(note.id);
  expect(reloaded?.propertyValues).toEqual(expect.arrayContaining([
    { id: property.id, collectionId, value: from }
  ]));
  render(BoardView, {
    props: {
      collection,
      view: {
        groupBy: ratingIsGroup ? property.id : status.id,
        subGroupBy: ratingIsGroup ? status.id : property.id
      },
      data: [reloaded, dropTarget]
    } as never
  });

  await mocks.drop!(new CustomEvent("dropItem", {
    detail: {
      item: resourceIdToElementId("item", note.id),
      group: ratingIsGroup ? to : "doing",
      subGroup: ratingIsGroup ? "doing" : to
    }
  }));

  expect(server.mutations()).toHaveLength(saved ? 1 : 0);
  const reopened = await collection.selectItem(note.id);
  expect(reopened?.propertyValues?.map(({ id, value }) => ({ id, value }))).toEqual(expect.arrayContaining([
    { id: status.id, value: saved ? "doing" : "todo" },
    { id: property.id, value: saved ? to : from },
    { id: remark.id, value: "Stored remark" }
  ]));
});

it("shows the stored property in the pane and sends no save when left untouched", async () => {
  serveProjectedRows(Resource.node, [note]);
  const state = { ...note, propertyValues: [], types: [{ id: collectionId, properties: [remark] }] };
  const pane = render(PropertiesPane, {
    props: { item: { ...writable(state), id: note.id }, resource: Resource.node, isVisibleProps: true } as never
  });

  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("Stored remark"));
  pane.unmount();
  expect(server.mutations()).toHaveLength(0);
});

it("distinguishes unassigned stars from zero and announces a selected rating", async () => {
  const onChange = vi.fn();
  const { rerender } = render(Rating, { props: { value: null, onChange } });

  const empty = screen.getByRole("group", { name: "Rating: Unassigned" });
  expect(within(empty).getByText("N/A")).toBeVisible();
  expect(within(empty).getAllByRole("button", { pressed: false })).toHaveLength(5);

  await rerender({ value: 0 });
  const zero = screen.getByRole("group", { name: "Rating: 0 out of 5" });
  expect(within(zero).queryByText("N/A")).not.toBeInTheDocument();
  await fireEvent.click(within(zero).getByRole("button", { name: "3 out of 5" }));
  expect(screen.getByRole("button", { name: "3 out of 5", pressed: true })).toBeVisible();
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ detail: 3 }));

  await rerender({ value: 3, isReadOnlyMode: true });
  expect(screen.getByRole("img", { name: "3 out of 5" })).toBeVisible();
});

it.each([
  { context: "clip", marks: 0 },
  { context: "rightpanel", marks: 1 }
])("shows $marks unset marks beside unassigned stars in the $context list", ({ context, marks }) => {
  const property = { ...rating, isShowOnCapture: true };
  render(PropertiesListView, {
    props: { types: [{ id: collectionId, properties: [property] }], values: [], resource: Resource.node, context } as never
  });

  const stars = screen.getByRole("group", { name: "Rating: Unassigned" });
  expect(within(stars).getAllByRole("button", { pressed: false })).toHaveLength(5);
  expect(within(stars).queryAllByText("N/A")).toHaveLength(marks);
});

it.each(numericFieldCases)("shows a $suffix $property.label as $shown in the pane and thumbnail", async ({ property, record, shown, locked }) => {
  const state = writable({
    ...record,
    propertyValues: [],
    types: [{ id: collectionId, properties: [property] }],
    isInReadOnlyMode: false
  });
  const pane = render(PropertiesPane, {
    props: { item: { ...state, id: record.id }, resource: Resource.node, isVisibleProps: true } as never
  });
  const thumbnail = render(GoalThumbnail, {
    props: {
      item: { ...goal, propertyValues: normalizePropertyRows(record.propertyValues) },
      accessPointId: collectionId,
      visibleProps: [property]
    } as never
  });

  await waitFor(() => {
    expect(within(pane.container).getByRole("spinbutton")).toHaveValue(shown);
    expect(within(thumbnail.container).getByRole("spinbutton")).toHaveValue(shown);
  });
  state.update((current) => ({ ...current, isInReadOnlyMode: true }));
  expect(await within(pane.container).findByRole("button", { name: locked })).toBeVisible();
  expect(server.mutations()).toHaveLength(0);
});

it.each(lockedCases)("shows $property.label as $shown in the locked pane", async ({ property, record, shown }) => {
  const state = writable({
    ...record,
    propertyValues: [],
    types: [{ id: collectionId, properties: [property] }],
    isInReadOnlyMode: true
  });
  const pane = render(PropertiesPane, {
    props: { item: { ...state, id: record.id }, resource: Resource.node, isVisibleProps: true } as never
  });

  expect(await within(pane.container).findByRole("button", { name: shown })).toBeVisible();
  expect(server.mutations()).toHaveLength(0);
});

it("counts, groups and tabs stored properties and renders them in a goal thumbnail", async () => {
  serveProjectedRows(Resource.objective, [
    goal,
    { ...goal, id: "objective:test-nonmember", collections: ["collection:test-other"] }
  ]);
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
