import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import * as auth from "@nucleum/client/runtime/account/auth";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { BlockAction } from "@nucleum/features/memory/markdown/md.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import { connectDatafnRemote } from "../../../../../tests/fixtures/datafn-remote";

type Editor = Record<"onAction" | "onRestructure", (e: { detail: object }) => void>;

const editor = vi.hoisted(() => ({ props: undefined as unknown }));

vi.mock("@nucleum/features/memory/markdown/NodularMarkdown.svelte", () => ({
  default: (_anchor: Node, props: unknown) => {
    editor.props = props;
  }
}));

import { ActiveNodeStore, resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import NodeContent from "./NodeContent.svelte";

let disconnect: (() => Promise<void>) | undefined;

afterEach(async () => {
  cleanup();
  editor.props = undefined;
  if (get(datafnRuntime)) datafnRuntime.set(null);
  await disconnect?.();
  disconnect = undefined;
  vi.restoreAllMocks();
});

it.each([
  ["at once", "prompt"],
  ["only once the copy is sent", "late"]
])("duplicates a note right after a paste with its lines when the server answers %s", async (name, key) => {
  const actorId = `test-paste-copy-${key}`;
  const namespace = `user:${actorId}`;
  const noteId = `node:paste-copy-${key}`;
  const keptId = `node:paste-copy-kept-${key}`;
  let isHeldBack = false;
  let answerPaste = () => {};
  const copySent = new Promise<void>((resolve) => { answerPaste = resolve; });
  vi.spyOn(auth, "authClient").mockResolvedValue({
    getSession: async () => ({ ok: true, data: { session: { actorId } } })
  } as Awaited<ReturnType<typeof auth.authClient>>);
  const destroy = await connectDatafnRemote(namespace, async (request: Request) => {
    if (!isHeldBack || !/\/(transact|mutation)$/.test(request.url)) return;
    if ((await request.text()).includes("(copy)")) answerPaste();
    await copySent;
  });
  disconnect = destroy;
  datafnRuntime.set({
    namespace,
    product: Product.NUCLEUM,
    mode: "sync-direct",
    storageDbName: null,
    remoteUrl: "https://datafn.test/datafn",
    bootResources: [],
    backgroundResources: [],
    destroy
  });
  for (const { id, ...record } of [
    { id: noteId, label: name, contentType: NodeType.NODULAR_MARKDOWN, mdChildOrder: [keptId] },
    { id: keptId, label: "", body: "Kept", contentType: NodeType.SIMPLE_TEXT, parent: noteId, mdParent: [noteId] }
  ]) assertDatafnMutationSucceeded(await datafn.node.mutate({ operation: "insert", id, record }));
  const node = new ActiveNodeStore(noteId);
  await node.init({ accessMode: AccessMode.PAGE, accessPoint: ResourceAccessPoint.SELF });
  render(NodeContent, {
    props: { node, mdId: "test" },
    context: new Map([[Context.CALENDAR_CONTENT, { publish: vi.fn() }]])
  });
  await vi.waitFor(() => expect(editor.props).toBeDefined());

  const blocks = [1, 2, 3].map((line) => ({
    id: `node:paste-copy-${key}-${line}`,
    contentType: NodeType.SIMPLE_TEXT,
    body: `Line ${line}`
  }));
  isHeldBack = key === "late";
  const { onAction, onRestructure } = editor.props as Editor;
  onAction({ detail: { action: BlockAction.INSERT_MANY, blocks } });
  onRestructure({ detail: { root: [keptId, ...blocks.map(({ id }) => id)], children: [], blocks } });
  await resolveNodeContextMenu(node.get(), ResourceAccessPoint.SELF)
    .flatMap(({ items }) => items ?? [])
    .find(({ value }) => value === "duplicate")
    ?.callback?.();

  async function readLines(filters: Record<string, unknown>) {
    const { data } = await datafn.node.query({ filters });
    expect(data).toHaveLength(1);
    return Promise.all((data[0].mdChildOrder as string[]).map(async (id) => (await datafn.node.select(id))?.body));
  }
  const expected = ["Kept", "Line 1", "Line 2", "Line 3"];
  expect(await readLines({ label: `${name} (copy)` })).toEqual(expected);
  await vi.waitFor(async () => expect(await readLines({ id: noteId })).toEqual(expected), { timeout: 10_000 });
}, 40_000);
