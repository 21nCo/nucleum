import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { datafn } from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { BlockAction } from "@nucleum/features/memory/markdown/md.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { forgetRefusedEdits } from "@nucleum/features/memory/node/held-note-saves";
import { resolveSpaceHeadingQueries } from "@nucleum/features/spaces/space.utils";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import {
  pass,
  refuse,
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

describe("inserting several blocks", () => {
  const pasted = ["node:paste-a", "node:paste-b"];
  const order = [keptId, ...pasted, deletedId];

  /** Stores the steps of a transaction, which the shared server answers without a verdict. */
  beforeEach(() => {
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (async (input, init) => {
      const response = await answer(input, init);
      if (!String(input).endsWith("/transact")) return response;
      const { result } = await response.clone().json();
      if (!result?.data) return response;
      const { steps } = JSON.parse(String(init?.body));
      for (const { mutation } of steps) {
        const stored = direct.server.records.get(mutation.id);
        direct.server.records.set(mutation.id, { ...stored, ...mutation.record, id: mutation.id });
      }
      return Response.json({ ok: true, result: { ok: true, results: steps.map(() => ({ ok: true })) } });
    }) as typeof fetch);
  });

  function paste(children: unknown[] = []) {
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({
      detail: {
        action: BlockAction.INSERT_MANY,
        blocks: pasted.map((id) => ({
          id,
          contentType: NodeType.SIMPLE_TEXT,
          body: id
        }))
      }
    });
    onRestructure({ detail: { root: order, children } });
  }

  it.each([499, 501])("saves a paste with %i steps without exceeding the transaction limit", async (steps) => {
    direct.server.intercept = ({ endpoint, body }) =>
      endpoint === "transact" && body.steps.length > 500
        ? Response.json({ ok: false, error: { code: "LIMIT_EXCEEDED", message: "Too many steps" } }, { status: 400 })
        : undefined;
    const blocks = Array.from({ length: steps - 1 }, (_, index) => ({
      id: `node:paste-${index}`,
      contentType: NodeType.SIMPLE_TEXT,
      body: `Line ${index}`
    }));
    const ids = blocks.map(({ id }) => id);
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({ detail: { root: ids, children: [], blocks } });
    await pass(2_000);

    const transactions = direct.server.requests.filter(({ endpoint }) => endpoint === "transact");
    const mutations = direct.server.mutations().flat();
    if (steps === 499) {
      expect(mutations).toEqual([]);
      expect(transactions.map(({ body }) => body.steps.length)).toEqual([steps]);
      expect(transactions[0].body.steps.at(-1).mutation.record.mdChildOrder).toEqual(ids);
    } else {
      expect(transactions).toEqual([]);
      expect(mutations.map(({ id }) => id)).toEqual([...ids, noteId]);
      expect(ids.filter((id) => direct.server.records.has(id))).toEqual(ids);
      expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(ids);
    }
    expect(publish).not.toHaveBeenCalledWith("error", {});
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it("sends the pasted blocks and the note order in one write", async () => {
    paste();
    await pass(0);
    const writes = direct.server.requests.filter(({ endpoint }) =>
      ["mutation", "transact"].includes(endpoint)
    );
    expect(writes).toHaveLength(1);
    const { body } = writes[0];
    const mutations = body.steps?.map(({ mutation }: { mutation: unknown }) => mutation) ?? body;
    expect(mutations).toEqual(expect.arrayContaining([
      ...pasted.map((id) => expect.objectContaining({ id })),
      expect.objectContaining({ id: noteId, record: expect.objectContaining({ mdChildOrder: order }) })
    ]));
  });

  it("keeps a large paste with nested lines in the same transaction", async () => {
    const [heading, ...lines] = Array.from({ length: 300 }, (_, index) => ({
      id: `node:paste-${index}`,
      contentType: index === 0 ? NodeType.HEADING1 : NodeType.SIMPLE_TEXT,
      body: "A pasted line with enough text to exceed the page-close byte limit"
    }));
    const descendants = lines.map(({ id }) => id);
    const blocks = [heading, ...lines];
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({
      detail: {
        root: [keptId, heading.id, deletedId],
        children: [
          { id: heading.id, children: descendants, factor: 1 },
          ...lines.map(({ id }) => ({ id, children: [], factor: 6 }))
        ],
        blocks
      }
    });
    await pass(0);
    const writes = direct.server.requests.filter(({ endpoint }) =>
      ["mutation", "transact"].includes(endpoint)
    );
    expect(writes).toHaveLength(1);
    expect(writes[0].endpoint).toBe("transact");
    const payload = writes[0].body;
    expect(new TextEncoder().encode(JSON.stringify(payload)).byteLength).toBeGreaterThan(65_536);
    expect(payload.steps).toHaveLength(301);
    expect(payload.steps[0].mutation.record.mdChildOrder).toEqual(descendants);
    expect(payload.steps.at(-1).mutation.record.mdChildOrder).toEqual([keptId, heading.id, deletedId]);
  });

  /** Pastes more lines than one request may hold. */
  function pasteOversized() {
    return pasteLines(501);
  }

  function pasteLines(length: number) {
    const blocks = Array.from({ length }, (_, index) => ({
      id: `node:paste-${index}`,
      contentType: NodeType.SIMPLE_TEXT,
      body: `Line ${index}`
    }));
    const ids = blocks.map(({ id }) => id);
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({ detail: { root: ids, children: [], blocks } });
    return ids;
  }

  it("keeps a later order when an oversized paste is still being sent", async () => {
    const release = direct.server.holdNextSave();
    const ids = pasteOversized();
    await pass(0);
    const later = [...ids, keptId];
    (editor.props as Editor).onRestructure({ detail: { root: later, children: [] } });
    await pass(2_000);
    release();
    await pass(5_000);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(later);
  });

  it("stores the order of an oversized paste when one line is refused", async () => {
    direct.server.refuseForGood(({ id }) => id === "node:paste-7");
    const ids = pasteOversized();
    await pass(5_000);
    expect(ids.filter((id) => !direct.server.records.has(id))).toEqual(["node:paste-7"]);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(ids);
    forgetRefusedEdits("node:paste-7");
  });

  it("stores a paste that is larger than one request may be", async () => {
    direct.server.intercept = ({ endpoint, body }) =>
      ["mutation", "transact"].includes(endpoint) && JSON.stringify(body).length > 5_242_880
        ? refuse("DATAFN_PAYLOAD_TOO_LARGE")
        : undefined;
    const blocks = pasted.map((id) => ({
      id,
      contentType: NodeType.SIMPLE_TEXT,
      body: "a".repeat(1_572_864)
    }));
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({ detail: { root: pasted, children: [], blocks } });
    await pass(5_000);
    expect(direct.server.requests.filter(({ endpoint }) => endpoint === "transact")).toEqual([]);
    expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(pasted);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it("sends a paste again when the answer does not say that it is stored", async () => {
    direct.server.intercept = ({ endpoint }) =>
      endpoint === "transact" ? Response.json({ ok: true, result: {} }) : undefined;
    paste();
    await pass(0);
    expect(publish).not.toHaveBeenCalledWith("success", {});
    direct.server.intercept = undefined;
    await pass(20_000);
    const [first, second] = direct.server.requests.filter(({ endpoint }) => endpoint === "transact");
    expect(second?.body).toEqual(first.body);
    expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it.each([
    ["an empty result", { ok: true, result: {} }],
    ["no result", { ok: true, result: null }]
  ])("stores every line by itself when a paste is always answered with %s", async (_name, answer) => {
    direct.server.intercept = ({ endpoint }) =>
      endpoint === "transact" ? Response.json(answer) : undefined;
    paste();
    await pass(0);
    expect(publish).not.toHaveBeenCalledWith("success", {});
    await pass(30_000);
    const writes = direct.server.requests.filter(({ endpoint }) =>
      ["mutation", "transact"].includes(endpoint)
    );
    expect(writes.map(({ endpoint }) => endpoint)).toEqual(["transact", "transact", "mutation"]);
    const steps = writes[0].body.steps.map(({ mutation }: any) => mutation);
    expect(steps.map(({ id }: any) => id)).toEqual([...pasted, noteId]);
    expect([writes[2].body].flat().map(({ id, clientId, mutationId }) => [id, clientId, mutationId]))
      .toEqual(steps.map(({ id, clientId, mutationId }: any) => [id, clientId, mutationId]));
    expect(pasted.map((id) => direct.server.records.get(id)?.body)).toEqual(pasted);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(order);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  /** Refuses a paste because of the steps that match, and each of those on its own too. */
  function refuseSteps(isRefused: (change: any) => boolean) {
    direct.server.refuseForGood(isRefused);
    const intercept = direct.server.intercept!;
    direct.server.intercept = (request) => {
      if (request.endpoint !== "transact") return intercept(request);
      const results = request.body.steps.map(({ mutation }: { mutation: unknown }) =>
        isRefused(mutation)
          ? { ok: false, errors: [{ code: "CONFLICT" }], error: { code: "CONFLICT" } }
          : { ok: false, rolledBack: true }
      );
      if (results.every(({ rolledBack }: { rolledBack?: boolean }) => rolledBack)) return undefined;
      return Response.json({
        ok: true,
        result: { ok: false, results, error: { code: "TRANSACTION_ROLLED_BACK" } }
      });
    };
  }

  it("stores every pasted line when only the note order is refused", async () => {
    refuseSteps(({ record }) => record?.mdChildOrder !== undefined);
    paste();
    await pass(5_000);
    expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual([keptId, deletedId]);
    expect(publish).toHaveBeenLastCalledWith("error", {});
    const [{ body }] = direct.server.requests.filter(({ endpoint }) => endpoint === "transact");
    const receipts = new Map(body.steps.map(({ mutation }: any) => [mutation.id, mutation.mutationId]));
    for (const { id, clientId, mutationId } of direct.server.mutations().flat()) {
      expect([clientId, mutationId]).toEqual(["nucleum-held-note", receipts.get(id)]);
    }
    forgetRefusedEdits(noteId);
  });

  it("stores a paste on a service that takes at most 100 steps", async () => {
    direct.server.intercept = ({ endpoint, body }) =>
      (endpoint === "transact" && body.steps.length > 100) || (endpoint === "mutation" && body.length > 100)
        ? refuse("LIMIT_EXCEEDED")
        : undefined;
    const blocks = Array.from({ length: 250 }, (_, index) => ({
      id: `node:paste-${index}`,
      contentType: NodeType.SIMPLE_TEXT,
      body: `Line ${index}`
    }));
    const ids = blocks.map(({ id }) => id);
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({ detail: { root: ids, children: [], blocks } });
    await pass(5_000);
    expect(ids.filter((id) => !direct.server.records.has(id))).toEqual([]);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(ids);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it("stores the other lines when one line keeps failing with an unknown error", async () => {
    direct.server.intercept = ({ endpoint, body }) => {
      if (!["mutation", "transact"].includes(endpoint)) return undefined;
      const changes = endpoint === "transact" ? body.steps.map(({ mutation }: any) => mutation) : body;
      return [changes].flat().some(({ id }: { id: string }) => id === "node:paste-2")
        ? refuse("INTERNAL")
        : undefined;
    };
    const ids = pasteLines(5);
    await pass(30_000);
    expect(ids.filter((id) => !direct.server.records.has(id))).toEqual(["node:paste-2"]);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(ids);
    expect(publish).not.toHaveBeenCalledWith("success", {});
    const requests = direct.server.requests.filter(({ endpoint }) =>
      ["mutation", "transact"].includes(endpoint)
    );
    expect(requests.slice(0, 3).map(({ endpoint }) => endpoint)).toEqual([
      "transact",
      "transact",
      "mutation"
    ]);
    direct.server.intercept = undefined;
    await pass(70_000);
    expect(ids.filter((id) => !direct.server.records.has(id))).toEqual([]);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it("keeps a paste in one request through several tries without a connection", async () => {
    direct.server.intercept = ({ endpoint }) => {
      if (endpoint !== "transact") return undefined;
      throw new TypeError("Failed to fetch");
    };
    const ids = pasteLines(5);
    await pass(60_000);
    direct.server.intercept = undefined;
    await pass(30_000);
    const requests = direct.server.requests.filter(({ endpoint }) =>
      ["mutation", "transact"].includes(endpoint)
    );
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.every(({ endpoint }) => endpoint === "transact")).toBe(true);
    expect(requests.at(-1)?.body.steps).toHaveLength(6);
    expect(ids.filter((id) => !direct.server.records.has(id))).toEqual([]);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it.each([
    { level: 1, contentType: NodeType.HEADING1, mdParent: [noteId] },
    { level: 2, contentType: NodeType.HEADING2, mdParent: [noteId, keptId] }
  ])("stores the parents of a level $level heading pasted under an open heading", async ({ level, contentType, mdParent }) => {
    const [heading, line] = pasted;
    direct.server.records.set(keptId, {
      ...direct.server.records.get(keptId), id: keptId, contentType: NodeType.HEADING1
    });
    const blocks = [
      { id: heading, contentType, body: "Heading" },
      { id: line, contentType: NodeType.SIMPLE_TEXT, body: "Line" }
    ].map((block) => ({ ...block, mdParent: [noteId, keptId] }));
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
    onRestructure({ detail: {
      root: [keptId, deletedId],
      children: [
        { id: keptId, factor: 1, children: [heading] },
        { id: heading, factor: level, children: [line] }
      ]
    } });
    await pass(5_000);
    expect(direct.server.records.get(heading)).toMatchObject({ mdParent, mdChildOrder: [line] });
  });

  it("leaves an order without the refused line once that line is deleted", async () => {
    const [refused, stored] = pasted;
    refuseSteps(({ id }) => id === refused);
    paste();
    await pass(5_000);
    expect(direct.server.records.has(refused)).toBe(false);
    expect(direct.server.records.has(stored)).toBe(true);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(order);
    direct.server.intercept = ({ endpoint, body }) =>
      endpoint === "mutation" && body.some(({ id }: { id: string }) => id === refused)
        ? refuse("NOT_FOUND")
        : undefined;
    const { onAction, onRestructure } = editor.props as Editor;
    onAction({ detail: { action: BlockAction.DELETE, source: refused } });
    onRestructure({ detail: { root: [keptId, stored, deletedId], children: [] } });
    await pass(5_000);
    expect(direct.server.records.has(refused)).toBe(false);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual([keptId, stored, deletedId]);
    expect(publish).toHaveBeenLastCalledWith("success", {});
  });

  it("stores every pasted line when another device changed the order after a lost answer", async () => {
    const theirs = [deletedId, keptId];
    direct.server.intercept = ({ endpoint }) => {
      if (endpoint !== "transact") return undefined;
      direct.server.intercept = undefined;
      const note = direct.server.records.get(noteId);
      direct.server.records.set(noteId, { ...note, id: noteId, mdChildOrder: theirs, text: "Theirs" });
      throw new TypeError("Failed to fetch");
    };
    paste();
    await pass(30_000);
    expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(theirs);
    expect(publish).toHaveBeenLastCalledWith("error", {});
    forgetRefusedEdits(noteId);
  });

  it("keeps an edit made while the answer of a separate save is lost", async () => {
    refuseSteps(({ record }) => record?.mdChildOrder !== undefined);
    const intercept = direct.server.intercept!;
    let isLost = false;
    direct.server.intercept = (request) => {
      if (isLost || request.endpoint !== "mutation") return intercept(request);
      isLost = true;
      const [first] = request.body;
      direct.server.records.set(first.id, { ...first.record, id: first.id });
      throw new TypeError("Failed to fetch");
    };
    paste();
    await pass(0);
    const [edited] = pasted;
    void node.updateBlock(edited, { body: "Edited" }).catch(() => undefined);
    await pass(30_000);
    const sent = direct.server.mutations().flat().filter(({ id }) => id === edited);
    expect(sent.at(-1).record.body).toBe("Edited");
    expect(sent.at(-1).mutationId).not.toBe(sent[0].mutationId);
    expect(direct.server.records.get(edited)?.body).toBe("Edited");
    forgetRefusedEdits(noteId);
  });

  describe("when an error interrupts the restructure", () => {
    const sentTimes = (id: string) => direct.server.requests
      .filter(({ endpoint }) => ["mutation", "transact"].includes(endpoint))
      .flatMap(({ body }) => (body.steps?.map(({ mutation }: any) => mutation) ?? [body].flat()) as any[])
      .filter((change) => change.id === id).length;

    it("stores the pasted lines once and reports the error when the order cannot be worked out", async () => {
      paste([null]);
      await pass(5_000);
      expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
      expect(pasted.map(sentTimes)).toEqual([1, 1]);
      expect(publish).toHaveBeenLastCalledWith("error", {});
    });

    it("stores the paste once when the error comes after it was handed over", async () => {
      const createBlocks = node.createBlocks;
      const handOver = vi.spyOn(node, "createBlocks").mockImplementation((...args) => {
        void createBlocks(...args);
        throw new Error("After the handover");
      });
      try {
        paste();
      } catch (error) {
        expect(error).toEqual(new Error("After the handover"));
      }
      await pass(5_000);
      expect(handOver).toHaveBeenCalledTimes(1);
      expect(pasted.map(sentTimes)).toEqual([1, 1]);
      expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(order);
    });
  });

  describe("right after typing", () => {
    const typed = () => void node.updateBlock(keptId, { body: "Typed" }, { isDebounced: true }).catch(() => undefined);
    const writes = () => direct.server.requests
      .filter(({ endpoint }) => ["mutation", "transact"].includes(endpoint))
      .map(({ endpoint, body }) => ({
        endpoint,
        changes: (body.steps?.map(({ mutation }: any) => mutation) ?? [body].flat()) as any[]
      }));
    const idsOf = ({ changes }: { changes: any[] }) => changes.map(({ id }) => id);

    it("sends the typed edit and the paste in the first request, the edit first", async () => {
      typed();
      await pass(100);
      expect(writes()).toEqual([]);
      paste();
      await pass(0);
      expect(writes().map(({ endpoint }) => endpoint)).toEqual(["transact"]);
      expect(idsOf(writes()[0])).toEqual([keptId, ...pasted, noteId]);
      expect(direct.server.records.get(keptId)?.body).toBe("Typed");
      expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    });

    it("stores the paste although the typed edit is refused, with the same ids", async () => {
      refuseSteps(({ id }) => id === keptId);
      typed();
      paste();
      await pass(5_000);
      expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
      expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(order);
      expect(direct.server.records.get(keptId)?.body).toBe("Kept");
      const [first, ...separate] = writes();
      expect(idsOf(first)).toEqual([keptId, ...pasted, noteId]);
      const receipts = new Map(first.changes.map(({ id, mutationId }) => [id, mutationId]));
      expect(separate.every(({ endpoint }) => endpoint === "mutation")).toBe(true);
      for (const { id, mutationId } of separate.flatMap(({ changes }) => changes)) {
        expect(mutationId).toBe(receipts.get(id));
      }
      forgetRefusedEdits(keptId);
    });

    it("repeats the edit and the paste unchanged after a lost connection", async () => {
      direct.server.intercept = ({ endpoint }) => {
        if (endpoint !== "transact") return undefined;
        direct.server.intercept = undefined;
        throw new TypeError("Failed to fetch");
      };
      typed();
      paste();
      await pass(30_000);
      const [first, second, ...rest] = writes();
      expect(idsOf(first)).toEqual([keptId, ...pasted, noteId]);
      expect(second).toEqual(first);
      expect(rest).toEqual([]);
      expect(publish).toHaveBeenLastCalledWith("success", {});
    });

    it("sends the edit first and by itself when both are too large for a closing page", async () => {
      typed();
      const ids = pasteLines(200);
      await pass(1_000);
      expect(writes().map(({ endpoint }) => endpoint)).toEqual(["mutation", "transact"]);
      expect(idsOf(writes()[0])).toEqual([keptId]);
      expect(idsOf(writes()[1])).toEqual([...ids, noteId]);
    });

    it("joins nothing while edits are compared after an interruption", async () => {
      direct.server.goOffline();
      typed();
      await pass(1_600);
      paste();
      direct.server.intercept = undefined;
      await pass(30_000);
      const sent = writes().filter(({ endpoint }) => endpoint === "transact");
      expect(sent.map(idsOf)).toEqual([[...pasted, noteId]]);
      expect(direct.server.records.get(keptId)?.body).toBe("Typed");
    });

    it("still deletes a block when the paste it was sent with is refused as not found", async () => {
      direct.server.refuseForNow(1);
      (editor.props as Editor).onAction({ detail: { action: BlockAction.DELETE, source: deletedId } });
      await pass(0);
      paste();
      direct.server.intercept = ({ endpoint }) => endpoint === "transact" ? refuse("NOT_FOUND") : undefined;
      await pass(30_000);
      expect(writes().find(({ endpoint }) => endpoint === "transact")?.changes[0].operation).toBe("trash");
      expect(direct.server.records.get(deletedId)?.trashedAt).toBe(1);
      expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    });

    it.each([
      ["the block", keptId],
      ["the text of the note", noteId]
    ])("keeps the newest text when the first change of %s fails once after a refused paste", async (_name, failingId) => {
      const type = (body: string) => {
        for (const [id, changes] of [[keptId, { body }], [noteId, { text: body }]] as const)
          void node.updateBlock(id, changes, { isDebounced: true }).catch(() => undefined);
      };
      let refuseGroup = () => {};
      const refused = new Promise<Response>((resolve) => (refuseGroup = () => resolve(refuse("CONFLICT"))));
      let hasFailed = false;
      direct.server.intercept = ({ endpoint, body }) => {
        if (endpoint === "transact") return refused;
        if (endpoint !== "mutation" || hasFailed) return undefined;
        hasFailed = true;
        const changes = [body].flat();
        const failing = changes.findIndex(({ id }) => id === failingId);
        return Response.json({
          ok: true,
          result: changes.map(({ id, record }, index) => {
            if (index === failing) return { ok: false, errors: [{ code: "INTERNAL", message: "No" }] };
            direct.server.records.set(id, { ...direct.server.records.get(id), ...record, id });
            return { ok: true };
          })
        });
      };
      type("Typed");
      paste([{ id: keptId, children: [], factor: 6 }]);
      await pass(0);
      type("Typed on");
      await pass(0);
      refuseGroup();
      await pass(60_000);
      const [group, separate] = writes();
      expect(idsOf(group)).toEqual([keptId, noteId, ...pasted, noteId, keptId]);
      expect(idsOf(separate)).toEqual(idsOf(group));
      expect(separate.changes.slice(0, 4).map(({ mutationId }) => mutationId))
        .toEqual(group.changes.slice(0, 4).map(({ mutationId }) => mutationId));
      expect(direct.server.records.get(keptId)?.body).toBe("Typed on");
      expect(direct.server.records.get(noteId)?.text).toBe("Typed on");
      expect(direct.server.records.get(noteId)?.mdChildOrder).toEqual(order);
      const sent = direct.server.mutations().flat().map(({ id }) => id);
      expect(pasted.map((id) => sent.filter((other) => other === id).length)).toEqual([1, 1]);
      expect(publish).toHaveBeenLastCalledWith("success", {});
    });

    it("sends what is left of an overwritten change with one new id, so a lost answer cannot undo a newer value", async () => {
      const edit = (changes: object) =>
        void node.updateBlock(keptId, changes, { isDebounced: true }).catch(() => undefined);
      let refuseGroup = () => {};
      const refused = new Promise<Response>((resolve) => (refuseGroup = () => resolve(refuse("CONFLICT"))));
      const receipts = new Set<string>();
      let tries = 0;
      direct.server.intercept = ({ endpoint, body }) => {
        if (endpoint === "transact") return refused;
        if (endpoint !== "mutation") return undefined;
        tries += 1;
        if (tries === 3) direct.server.records.get(keptId)!.label = "Newer";
        const result = [body].flat().map(({ id, mutationId, record }, index) => {
          if (tries === 1 && index === 0) return { ok: false, errors: [{ code: "INTERNAL", message: "No" }] };
          if (!receipts.has(mutationId))
            direct.server.records.set(id, { ...direct.server.records.get(id), ...record, id });
          if (mutationId) receipts.add(mutationId);
          return { ok: true };
        });
        if (tries === 2) throw new TypeError("Failed to fetch");
        return Response.json({ ok: true, result });
      };
      edit({ body: "Typed", label: "Older" });
      paste([{ id: keptId, children: [], factor: 6 }]);
      await pass(0);
      edit({ body: "Typed on" });
      refuseGroup();
      await pass(60_000);
      const [group, , stored, repeated, ...rest] = writes();
      const [{ mutationId, record }] = stored.changes;
      expect(record).toMatchObject({ label: "Older" });
      expect(record).not.toHaveProperty("body");
      expect(mutationId).toEqual(expect.any(String));
      expect(group.changes.map((change) => change.mutationId)).not.toContain(mutationId);
      expect(repeated).toEqual(stored);
      expect(rest).toEqual([]);
      expect(direct.server.records.get(keptId)).toMatchObject({ body: "Typed on", label: "Newer" });
      expect(publish).toHaveBeenLastCalledWith("success", {});
    });
  });

  it("shows a pasted heading in a heading tree that is already open", async () => {
    direct.server.intercept = ({ endpoint, body }) =>
      endpoint === "pull"
        ? Response.json({
            ok: true,
            result: {
              ok: true,
              records: Object.fromEntries(Object.keys(body.cursors).map((resource) => [resource, []])),
              deleted: {},
              cursors: body.cursors
            }
          })
        : undefined;
    const { blocks } = resolveSpaceHeadingQueries(noteId);
    const signal = datafn.node.signal(blocks as never);
    let shown: { id: string }[] = [];
    const stop = signal.subscribe((value) => (shown = (value as typeof shown) ?? []));
    await vi.waitFor(() => expect(shown.map(({ id }) => id)).toContain(keptId));
    paste();
    await pass(1_000);
    expect(pasted.filter((id) => direct.server.records.has(id))).toEqual(pasted);
    await vi.waitFor(() => expect(shown.map(({ id }) => id)).toEqual(expect.arrayContaining(pasted)));
    stop();
    signal.dispose();
  });
});
