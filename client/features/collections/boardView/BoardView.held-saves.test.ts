import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { datafn } from "@nucleum/datafn/datafn.store";
import { resourceIdToElementId } from "@nucleum/datafn/resource.utils";
import {
  isAskedBeforeLeaving,
  pass,
  useDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

type PaneProps = {
  data: { id: string; propertyValues: { id: string; value: unknown }[] }[];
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
const card = { id: cardId, propertyValues: [{ id: statusId, value: "todo" }] };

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
  return (panes.latest as PaneProps).data[0].propertyValues[0].value;
}

describe("dropping a card on the board without offline storage", () => {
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
});
