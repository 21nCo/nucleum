import "@tests/fixtures/match-media";
import { expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { Product } from "@nucleum/client/config/product.type";
import * as auth from "@nucleum/client/runtime/account/auth";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { hasRefusedEdits } from "@nucleum/features/memory/node/held-note-saves";
import { RefusedSaveError } from "./reported-save-error";
import { ActiveNodeStore, resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import { connectDatafnRemote } from "@tests/fixtures/datafn-remote";
import { refuse } from "@tests/fixtures/direct-datafn";

it("copies an open refused title only for the account that typed it", async () => {
  const id = "node:test-copy-draft";
  const draft = "A private draft";
  let disconnect: (() => Promise<void>) | undefined;
  const session = vi.spyOn(auth, "authClient");
  async function openAccount(actorId: string, label: string) {
    const namespace = `user:${actorId}`;
    session.mockResolvedValue({
      getSession: async () => ({ ok: true, data: { session: { actorId } } })
    } as Awaited<ReturnType<typeof auth.authClient>>);
    disconnect = await connectDatafnRemote(namespace, async (request) => {
      if (!request.url.endsWith("/mutation")) return;
      const body = await request.json();
      if ([body].flat().some(({ record }) => record?.label === draft)) return refuse();
    });
    datafnRuntime.set({
      namespace,
      product: Product.NUCLEUM,
      mode: "sync-direct",
      storageDbName: null,
      remoteUrl: "https://datafn.test/datafn",
      bootResources: [],
      backgroundResources: [],
      destroy: disconnect
    });
    assertDatafnMutationSucceeded(await datafn.node.mutate({
      operation: "insert",
      id,
      record: { label, contentType: NodeType.NODULAR_MARKDOWN, mdChildOrder: [] }
    }));
    const node = new ActiveNodeStore(id);
    await node.init({ accessMode: AccessMode.PAGE, accessPoint: ResourceAccessPoint.SELF });
    return node;
  }

  async function duplicate(node: ActiveNodeStore, expected: string) {
    const action = resolveNodeContextMenu(node.get(), ResourceAccessPoint.SELF)
      .flatMap(({ items }) => items ?? [])
      .find(({ value }) => value === "duplicate");
    expect(action?.callback).toBeDefined();
    await action?.callback?.();
    const { data } = await datafn.node.query({ filters: { label: { $in: [
      `${draft} (copy)`, "Another account's note (copy)"
    ] } } });
    expect(data.map(({ label }) => label)).toEqual([expected]);
  }

  try {
    const ownNote = await openAccount("test-owner", "Stored title");
    ownNote.toggleEditMode(true);
    await expect(ownNote.modifyChecked({ label: draft })).rejects.toBeInstanceOf(RefusedSaveError);
    expect(hasRefusedEdits([id])).toBe(true);
    await duplicate(ownNote, `${draft} (copy)`);
    expect((await datafn.node.select(id))?.label).toBe("Stored title");
    expect(hasRefusedEdits([id])).toBe(true);

    await disconnect?.();
    datafnRuntime.set(null);
    disconnect = undefined;
    const otherNote = await openAccount("test-other", "Another account's note");
    await duplicate(otherNote, "Another account's note (copy)");
  } finally {
    if (get(datafnRuntime)) datafnRuntime.set(null);
    await disconnect?.();
    session.mockRestore();
  }
});
