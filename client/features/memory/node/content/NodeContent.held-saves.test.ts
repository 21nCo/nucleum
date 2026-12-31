import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { BlockAction } from "@nucleum/features/memory/markdown/md.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { forgetRefusedEdits } from "@nucleum/features/memory/node/held-note-saves";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import {
  pass,
  useDirectDatafn
} from "../../../../../tests/fixtures/direct-datafn";

type Editor = Record<"onAction" | "onRestructure", (e: { detail: object }) => void>;

const editor = vi.hoisted(() => ({ props: undefined as unknown }));

vi.mock("@nucleum/features/memory/markdown/NodularMarkdown.svelte", () => ({
  default: (_anchor: Node, props: unknown) => {
    editor.props = props;
  }
}));

import { ActiveNodeStore } from "@nucleum/features/memory/node/node.store";
import NodeContent from "./NodeContent.svelte";

const noteId = "node:note";
const keptId = "node:kept";
const deletedId = "node:deleted";
const publish = vi.fn();
let node: ActiveNodeStore;

const direct = useDirectDatafn(async ({ records }) => {
  const add = (id: string, value: object) =>
    records.set(id, { id, createdAt: 1, updatedAt: 1, ...value });
  add(noteId, {
    text: "",
    contentType: NodeType.NODULAR_MARKDOWN,
    mdChildOrder: [keptId, deletedId]
  });
  const contentType = NodeType.SIMPLE_TEXT;
  add(keptId, { body: "Kept", contentType, parent: noteId });
  add(deletedId, { body: "Deleted", contentType, parent: noteId });
  node = new ActiveNodeStore(noteId);
  await node.init({ accessPoint: ResourceAccessPoint.CALENDAR });
});

beforeEach(async () => {
  render(NodeContent, {
    props: { node, mdId: "test" },
    context: new Map([[Context.CALENDAR_CONTENT, { publish }]])
  });
  await pass(10);
  publish.mockClear();
});

afterEach(cleanup);

it.each([
  ["a block", BlockAction.DELETE, deletedId],
  ["several blocks", BlockAction.DELETE_MANY, [deletedId]]
])("reports no success while deleting %s is retried", async (_name, action, source) => {
  direct.server.intercept = ({ endpoint, body }) =>
    endpoint === "mutation"
      ? Response.json({ ok: true, result: body.map(({ operation }: { operation: string }) =>
          operation === "trash"
            ? { ok: false, errors: [{ code: "INTERNAL", message: "Try again" }] }
            : { ok: true }
        ) })
      : undefined;
  const { onAction, onRestructure } = editor.props as Editor;
  onAction({ detail: { action, source } });
  onRestructure({ detail: { root: [keptId], children: [] } });
  await pass(5_000);
  const sent = direct.server.mutations().flat();
  expect(sent.some(({ record }) => record?.mdChildOrder)).toBe(true);
  expect(publish).toHaveBeenLastCalledWith("retrying", {});
  expect(publish).not.toHaveBeenCalledWith("success", {});

  direct.server.intercept = undefined;
  await pass(10_000);
  expect(direct.server.records.get(deletedId)?.trashedAt).toBe(1);
  expect(publish).toHaveBeenLastCalledWith("success", {});
});

it("reports no success for a refused deletion", async () => {
  direct.server.refuseForGood(({ operation }) => operation === "trash");
  const { onAction, onRestructure } = editor.props as Editor;
  onAction({ detail: { action: BlockAction.DELETE, source: deletedId } });
  onRestructure({ detail: { root: [keptId], children: [] } });
  await pass(5_000);
  expect(publish).toHaveBeenLastCalledWith("error", {});
  expect(publish).not.toHaveBeenCalledWith("success", {});
  forgetRefusedEdits(deletedId);
});

it("takes its message away when it closes during a retry", async () => {
  direct.server.refuseForNow();
  const { onRestructure } = editor.props as Editor;
  onRestructure({ detail: { root: [keptId], children: [] } });
  await pass(2_000);
  expect(publish).toHaveBeenLastCalledWith("retrying", {});
  cleanup();
  expect(publish).toHaveBeenLastCalledWith("closed", {});
});
