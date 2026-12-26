import { cleanup, render } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  datafn,
  destroyNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { resourceIdToElementId } from "@nucleum/datafn/resource.utils";
import {
  createDirectServer,
  openDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

type PaneProps = {
  data: { id: string; propertyValues: { id: string; value: unknown }[] }[];
  onDropItem: (event: CustomEvent) => Promise<void>;
};

const panes = vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
  return { latest: undefined as unknown };
});

vi.mock("@nucleum/features/collections/boardView/BoardPane.svelte", () => ({
  default: (_anchor: unknown, props: unknown) => {
    panes.latest = props;
  }
}));

import BoardView from "./BoardView.svelte";

const cardId = "node:card";
const statusId = "property:status";
const options = ["todo", "doing", "done"].map((id) => ({ id, label: id }));

let server: ReturnType<typeof createDirectServer>;

function pass(ms: number) {
  return vi.advanceTimersByTimeAsync(ms);
}

function renderBoard() {
  const collection = {
    ...writable({
      id: "collection:one",
      properties: [
        { id: statusId, type: "single-select", label: "Status", config: { options } }
      ]
    }),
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
      data: [{ id: cardId, propertyValues: [{ id: statusId, value: "todo" }] }]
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

function storeStatus(value: string) {
  server.records.set(cardId, {
    id: cardId,
    propertyValues: [{ id: statusId, value }]
  });
}

beforeEach(async () => {
  server = createDirectServer();
  await openDirectDatafn();
  storeStatus("todo");
  server.requests.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(async () => {
  server.intercept = undefined;
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

describe("dropping a card on the board without offline storage", () => {
  it("moves the card at once while its save is held", async () => {
    renderBoard();
    void drop("doing");
    await pass(10);

    expect(server.mutations()).toHaveLength(0);
    expect(shownStatus()).toBe("doing");
  });

  it("saves a card moved back before the first move was stored", async () => {
    renderBoard();
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation"
        ? Response.json(
            { ok: false, error: { code: "RATE_LIMITED", message: "Wait" } },
            { status: 429, headers: { "Retry-After": "5" } }
          )
        : undefined;
    void drop("doing");
    await pass(1_500);
    void drop("todo");
    await pass(10);
    server.intercept = undefined;
    await pass(5_000);

    expect(server.records.get(cardId)?.properties?.[statusId]).toBe("todo");
    expect(shownStatus()).toBe("todo");
  });

  it("puts the card back when the server turns the move down for good", async () => {
    renderBoard();
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation"
        ? Response.json(
            { ok: false, error: { code: "FORBIDDEN", message: "No" } },
            { status: 403 }
          )
        : undefined;
    const refused = expect(drop("doing")).rejects.toThrow();
    await pass(1_500);

    await refused;
    expect(shownStatus()).toBe("todo");
  });
});
