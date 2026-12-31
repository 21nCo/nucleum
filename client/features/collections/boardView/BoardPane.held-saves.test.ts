import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import {
  ChangedElsewhereError,
  ReportedSaveError
} from "@nucleum/features/records/reported-save-error";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

vi.mock("@nucleum/features/collections/CollectionItems.svelte", () => ({ default: () => {} }));

import BoardPane from "./BoardPane.svelte";

const statusId = "property:status";
const levelId = "property:level";
const property = (id: string) => ({
  id,
  type: "single-select",
  label: id,
  config: { options: [{ id: "one", label: "One" }] }
});

afterEach(cleanup);

function dropCardOn(zone: Element) {
  const card = document.createElement("div");
  card.className = "resource";
  card.id = "card";
  document.body.append(card);
  card.dispatchEvent(new Event("dragstart", { bubbles: true }));
  zone.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  card.remove();
}

it.each([
  ["a column", undefined, ".board", new ReportedSaveError("The change was refused")],
  ["a group in a column", levelId, ".subgroup", new ChangedElsewhereError("The value changed elsewhere")]
])("leaves no error behind when a move to %s is not saved", async (_name, subGroupBy, zone, error) => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  let moves = 0;
  const onDropItem = async () => {
    moves += 1;
    throw error;
  };
  const { container } = render(BoardPane, {
    props: {
      collection: writable({ id: "collection:one", properties: [property(statusId), property(levelId)] }),
      view: { groupBy: statusId, subGroupBy },
      group: { value: "one", label: "One" },
      data: [],
      onDropItem
    } as never
  });
  dropCardOn(container.querySelector(zone)!);
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", unhandled);
  expect(moves).toBe(1);
  expect(unhandled).not.toHaveBeenCalled();
  expect(get(toasts)).toEqual([]);
});
