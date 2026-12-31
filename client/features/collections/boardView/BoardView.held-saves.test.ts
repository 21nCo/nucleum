import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { datafn } from "@nucleum/datafn/datafn.store";
import { findHeldPropertyValue, rememberStored, saveNoteMutation } from "@nucleum/features/memory/node/held-note-saves";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resourceIdToElementId } from "@nucleum/datafn/resource.utils";
import {
  isAskedBeforeLeaving,
  pass,
  refuse,
  signInElsewhere,
  useDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

/** A stored property has its value in `$relation_metadata`, one moved here has it itself. */
type PropertyRow = { id: string; value?: unknown; $relation_metadata?: { value: unknown } };

type PaneProps = {
  data: { id: string; propertyValues: PropertyRow[] }[];
  onDropItem: (event: CustomEvent) => Promise<void>;
};

const panes = vi.hoisted(() => ({ latest: undefined as unknown }));

vi.mock("@nucleum/features/collections/boardView/BoardPane.svelte", () => ({
  default: (_anchor: unknown, props: unknown) => {
    panes.latest = props;
  }
}));

import BoardView from "./BoardView.svelte";

const cardId = "node:card";
const statusId = "property:status";
const options = ["todo", "doing", "done"].map((id) => ({ id, label: id }));
const status = { id: statusId, type: "single-select", label: "Status", config: { options } };
const other = { id: "property:other", label: "Other", $relation_metadata: { value: "Untouched" } };
const stored = { id: statusId, label: "Status", $relation_metadata: { value: "todo" } };
const card = { id: cardId, propertyValues: [stored, other] };

const test = useDirectDatafn(({ records }) => records.set(cardId, card));
afterEach(cleanup);

function renderBoard() {
  const collection = {
    ...writable({ id: "collection:one", properties: [status] }),
    id: "collection:one",
    selectItem: async (id: string) => {
      const result = await datafn.node.query({ filters: { id }, limit: 1 } as never);
      return (result as { data: unknown[] }).data[0];
    }
  };
  render(BoardView, {
    props: {
      collection,
      view: { groupBy: statusId, subGroupBy: undefined },
      data: [card]
    } as never
  });
}

function drop(group: string) {
  return (panes.latest as PaneProps).onDropItem(
    new CustomEvent("dropItem", {
      detail: { item: resourceIdToElementId("item", cardId), group }
    })
  );
}

function shownStatus() {
  const row = (panes.latest as PaneProps).data[0].propertyValues.find(({ id }) => id === statusId);
  return row?.$relation_metadata ? row.$relation_metadata.value : row?.value;
}

describe("dropping a card on the board without offline storage", () => {
  it("keeps a private property off another account's card when the session answer times out", async () => {
    renderBoard();
    rememberStored(card);
    test.server.refuseForNow();
    void saveNoteMutation(Resource.node, {
      operation: "relate",
      id: cardId,
      relations: { propertyValues: [{ $ref: other.id, value: "Private draft" }] }
    });
    await pass(0);
    const refused = test.server.intercept;
    let answer = () => {};
    const session = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    signInElsewhere("user-two");
    test.server.intercept = (request) =>
      request.endpoint === "session" ? session : refused?.(request);
    const moving = drop("doing").catch(() => undefined);
    await pass(3_100);
    const shown = (panes.latest as PaneProps).data[0].propertyValues.find(({ id }) => id === other.id);
    const inlineDraft = findHeldPropertyValue(cardId, other.id);
    let refusedEdit = false;
    const editing = saveNoteMutation(Resource.node, {
      operation: "relate",
      id: cardId,
      relations: { propertyValues: [{ $ref: other.id, value: "Second account's edit" }] }
    }).catch(() => (refusedEdit = true));
    answer();
    await pass(0);
    const otherAccountRecord = test.server.records.get(cardId);
    const sentAccounts = test.server.requests.filter(({ endpoint }) => endpoint === "mutation")
      .map(({ account }) => account);
    signInElsewhere("user-one");
    test.server.intercept = undefined;
    await pass(10_000);
    await moving;
    await editing;

    expect(shown).toEqual(other);
    expect(inlineDraft).toBeUndefined();
    expect(refusedEdit).toBe(true);
    expect(otherAccountRecord).toEqual(card);
    expect(sentAccounts).toEqual(["user:user-one"]);
    expect(test.server.records.get(cardId)?.properties).toEqual({ [other.id]: "Private draft" });
  });

  it("moves the card at once, also back before the first move was stored", async () => {
    renderBoard();
    test.server.refuseForNow();
    void drop("doing");
    await pass(10);
    expect(test.server.mutations()).toHaveLength(0);
    expect(shownStatus()).toBe("doing");
    await pass(1_500);
    void drop("todo");
    await pass(10);
    test.server.intercept = undefined;
    await pass(5_000);
    expect(test.server.records.get(cardId)?.properties?.[statusId]).toBe("todo");
    expect(shownStatus()).toBe("todo");
  });

  it("puts the card back when the server turns the move down for good", async () => {
    renderBoard();
    test.server.refuseForGood();
    const refused = expect(drop("doing")).rejects.toThrow();
    await pass(1_500);
    await refused;
    expect(shownStatus()).toBe("todo");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("shows where the server has the card when an older move is refused after a newer one", async () => {
    renderBoard();
    const release = test.server.holdNextSave(refuse());
    const refused = expect(drop("doing")).rejects.toThrow();
    await pass(1_500);
    void drop("done");
    await pass(4_000);
    void drop("doing");
    await pass(4_000);
    release();
    await refused;
    expect(shownStatus()).toBe("doing");
    await pass(10_000);
    expect(test.server.records.get(cardId)?.properties?.[statusId]).toBe("doing");
    expect(shownStatus()).toBe("doing");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("saves only the moved property", async () => {
    renderBoard();
    void drop("doing");
    await pass(1_500);
    const [[{ relations }]] = test.server.mutations();
    expect(relations.propertyValues).toMatchObject([{ $ref: statusId, value: "doing" }]);
    expect(relations.propertyValues).toHaveLength(1);
  });

  it("puts the card back where the server has it after two refused moves", async () => {
    renderBoard();
    test.server.refuseForNow();
    const first = expect(drop("doing")).rejects.toThrow();
    await pass(1_500);
    const second = expect(drop("done")).rejects.toThrow();
    await pass(10);
    expect(shownStatus()).toBe("done");
    test.server.refuseForGood();
    await pass(6_000);
    await Promise.all([first, second]);
    expect(shownStatus()).toBe("todo");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("does not replace a newer edit of the property when the session answer is slow", async () => {
    renderBoard();
    test.server.refuseForNow();
    void drop("doing");
    await pass(1_600);
    let answer = () => {};
    const answered = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const refuseSaves = test.server.intercept;
    test.server.intercept = (request) =>
      request.endpoint === "session" ? answered : refuseSaves?.(request);
    void drop("todo");
    await pass(3_100);
    const shownAfterLimit = shownStatus();
    void saveNoteMutation(Resource.node, {
      operation: "relate",
      id: cardId,
      relations: { propertyValues: [{ $ref: statusId, value: "done" }] }
    });
    await pass(5_000);
    test.server.intercept = undefined;
    answer();
    await pass(10_000);
    expect(test.server.records.get(cardId)?.properties?.[statusId]).toBe("done");
    expect(shownAfterLimit).toBe("todo");
  });
});
