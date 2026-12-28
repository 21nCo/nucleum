import "fake-indexeddb/auto";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { resolveObjectiveContextMenu } from "@nucleum/features/focus/goals/goal.store";
import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import { resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import type { INode } from "@nucleum/features/memory/node/node.type";
import {
  moveOutOfCollection,
  queryMoveTargets
} from "@nucleum/features/records/resource-move";
import { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
import {
  SpaceNavItemType,
  type ISpace,
  type ISpaceNavItem,
  type ISpaceResourceNavItem
} from "@nucleum/features/spaces/space.type";
import { collectResourceItems } from "@nucleum/features/spaces/space.utils";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import {
  configureResourceActionHost,
  type ResourceActionHost
} from "@nucleum/shared-state/resources/resource-action-host";

const writes = vi.hoisted(() => ({
  isRefused: (_mutation: any): boolean => false,
  intercept: async (_mutation: any, apply: () => Promise<unknown>) => apply()
}));
const spaceSearch = vi.hoisted(() => ({
  results: undefined as unknown[] | undefined
}));

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const refusal = { ok: false, error: new Error("Fake write failure") };
  const refusable = (source: any): any =>
    new Proxy(source, {
      get(_, key) {
        if (key === "table")
          return (name: string) => refusable(source.table(name));
        if (key === "space") return refusable(source.space);
        if (key === "search") {
          return (input: { resources?: string[] }) =>
            input.resources?.includes("space") && spaceSearch.results
              ? Promise.resolve({ results: spaceSearch.results })
              : source.search(input);
        }
        if (key !== "mutate") return source[key];
        return async (mutation: any) =>
          writes.intercept(mutation, () =>
            writes.isRefused(mutation)
              ? Promise.resolve(refusal)
              : source.mutate(mutation)
          );
      }
    });
  return { ...actual, datafn: refusable(actual.datafn) };
});

const noteId = "node:move-note";
const from = "collection:move-from";
const kept = "collection:move-kept";
const target = "collection:move-target";
const objectives = "collection:move-objectives";

const note = (contentType = NodeType.NODULAR_MARKDOWN) =>
  ({ id: noteId, label: "Example note", contentType }) as unknown as INode;
const objective = (parentId?: string) =>
  ({
    id: "objective:move-example",
    label: "Example objective",
    parentId
  }) as unknown as IObjectiveThumb;

const noteMenu = (accessPoint: ResourceAccessPoint, type?: NodeType) =>
  resolveNodeContextMenu(note(type), accessPoint, { accessPointId: from });
const objectiveMenu = (accessPoint: ResourceAccessPoint, parentId?: string) =>
  resolveObjectiveContextMenu(objective(parentId), accessPoint, {
    collectionId: from
  });

const findAction = (menu: IContextMenu, value: string) =>
  menu.flatMap((group) => group.items ?? []).find((x) => x.value === value);

describe("Move to... in the menu of an item", () => {
  const menus: [string, (accessPoint: ResourceAccessPoint) => IContextMenu][] =
    [
      ["a note", (point) => noteMenu(point)],
      ["an image", (point) => noteMenu(point, NodeType.IMAGE)],
      ["an objective", (point) => objectiveMenu(point)]
    ];

  it.each(menus)("asks where to move %s in a collection", async (_, menu) => {
    const requestMove = vi.fn();
    configureResourceActionHost({
      requestMove
    } as unknown as ResourceActionHost);
    const action = findAction(menu(ResourceAccessPoint.COLLECTION), "moveTo");

    expect(action).toMatchObject({ label: "Move to..." });
    await action?.callback?.();

    expect(requestMove).toHaveBeenCalledWith({
      item: expect.objectContaining({ id: expect.any(String) }),
      collectionId: from
    });
  });

  it.each(menus)("is not offered for %s elsewhere", (_, menu) => {
    for (const accessPoint of [
      ResourceAccessPoint.LIBRARY,
      ResourceAccessPoint.BROWSER,
      ResourceAccessPoint.SPACE,
      ResourceAccessPoint.SELF
    ]) {
      expect(findAction(menu(accessPoint), "moveTo")).toBeUndefined();
    }
  });

  it("is not offered when the context is the item itself", () => {
    const menu = resolveNodeContextMenu(
      note(),
      ResourceAccessPoint.COLLECTION,
      { accessPointId: noteId }
    );
    expect(findAction(menu, "moveTo")).toBeUndefined();
  });

  it("leaves a sub objective's Move picking a parent objective", async () => {
    const runAction = vi.fn();
    configureCommandHost({ runAction } as unknown as Parameters<
      typeof configureCommandHost
    >[0]);
    const menu = objectiveMenu(
      ResourceAccessPoint.COLLECTION,
      "objective:move-parent"
    );

    expect(findAction(menu, "moveTo")).toBeDefined();
    await findAction(menu, "move")?.callback?.();

    expect(runAction).toHaveBeenCalledWith("selectParentObjective", {
      componentParams: expect.objectContaining({ action: "move" })
    });
  });
});

describe("moving an item out of a collection", () => {
  const request = {
    item: { id: noteId, label: "Example note" },
    collectionId: from
  };

  beforeEach(async () => {
    appStore.set({ ...get(appStore), product: Product.NUCLEUM });
    await initializeNucleumDatafn({
      product: Product.NUCLEUM,
      account: { dataMode: UserDataMode.LOCAL, userId: "resource-move-test" },
      dapId: "resource-move-dap",
      env: `test-${crypto.randomUUID()}`
    });
    for (const [id, resource] of [
      [from, "node"],
      [kept, "node"],
      [target, "node"],
      [objectives, "objective"]
    ]) {
      await datafn.collection.mutate({
        operation: "insert",
        id,
        record: { id, label: `Example ${id.split("-")[1]}`, resource }
      } as any);
    }
    await datafn.node.mutate([
      {
        operation: "insert",
        id: noteId,
        record: {
          id: noteId,
          label: "Example note",
          body: "",
          contentType: NodeType.NODULAR_MARKDOWN
        }
      },
      {
        operation: "relate",
        id: noteId,
        relations: { collections: [from, kept] }
      }
    ] as any);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    writes.isRefused = () => false;
    writes.intercept = async (_, apply) => apply();
    spaceSearch.results = undefined;
    recentsStore.set({ recents: [], isInitialized: false });
    await destroyNucleumDatafn();
  });

  async function insertSpace(id: string) {
    await datafn.space.mutate({
      operation: "insert",
      id,
      record: { id, label: "Example space", view: "sidenav", items: [] }
    } as any);
    return id;
  }

  async function readCollections() {
    const result = await datafn
      .table(Resource.node)
      .relation("collections")
      .query(noteId, { select: ["id"] });
    return result.data.map((record: any) => record.id).sort();
  }

  async function readSpaceItems(id: string) {
    const space = (await datafn.space.select(id)) as ISpace;
    return collectResourceItems(space.items ?? []).map((x) => x.resourceId);
  }

  /** Makes DataFn refuse the writes that add or remove this collection. */
  function failWrite(operation: string, collectionId: string) {
    writes.isRefused = (mutation) =>
      mutation?.operation === operation &&
      JSON.stringify(mutation.relations).includes(collectionId);
  }

  function isSourceUnlink(mutation: any) {
    return (
      mutation?.operation === "unrelate" &&
      mutation.relations?.collections?.includes(from)
    );
  }

  const spaceLink = (id: string, resourceId: string): ISpaceResourceNavItem => ({
    id,
    type: SpaceNavItemType.RESOURCE,
    label: "Example link",
    resourceId,
    resourceType: Resource.node
  });

  async function saveSpaceItems(id: string, items: ISpaceNavItem[]) {
    await datafn.space.mutate({ operation: "merge", id, record: { items } });
  }

  it("joins the picked collection and keeps the other ones", async () => {
    await moveOutOfCollection(request, target);
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("shows the destination membership immediately in a hydrated sync client", async () => {
    const local = get(datafnRuntime)!;
    const fetch = vi.fn(async () =>
      Response.json({ ok: true, result: { ok: true } })
    );
    await datafn.switchContext({
      namespace: local.namespace,
      storage: local.storage,
      sync: {
        mode: "sync",
        remote: "https://datafn.test/datafn",
        offlinability: true,
        ws: false,
        http: { fetch }
      }
    });
    datafnRuntime.set({ ...local, mode: "sync" });

    await moveOutOfCollection(request, target);

    expect(await readCollections()).toEqual([kept, target]);
  });

  it("only leaves the collection when it is in the picked one already", async () => {
    await moveOutOfCollection(request, kept);
    expect(await readCollections()).toEqual([kept]);
  });

  it("joins the picked space and keeps the other collections", async () => {
    const space = await insertSpace("space:move-target");
    await moveOutOfCollection(request, space);
    expect(await readCollections()).toEqual([kept]);
    expect(await readSpaceItems(space)).toEqual([noteId]);
  });

  it("stays when joining the picked collection fails", async () => {
    failWrite("relate", target);
    await expect(moveOutOfCollection(request, target)).rejects.toThrow(
      "Fake write failure"
    );
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("stays when joining the picked space fails", async () => {
    const space = await insertSpace("space:move-refused");
    vi.spyOn(ActiveSpaceStore.prototype, "appendItems").mockResolvedValue(
      false
    );
    await expect(moveOutOfCollection(request, space)).rejects.toThrow();
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("stays when the picked collection was trashed meanwhile", async () => {
    await datafn.collection.mutate({ operation: "trash", id: target } as any);
    await expect(moveOutOfCollection(request, target)).rejects.toThrow(
      "no longer available"
    );
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("takes a new addition back when leaving the collection fails", async () => {
    failWrite("unrelate", from);
    await expect(moveOutOfCollection(request, target)).rejects.toThrow(
      "Fake write failure"
    );
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("keeps an earlier membership of the target when leaving fails", async () => {
    failWrite("unrelate", from);
    await expect(moveOutOfCollection(request, kept)).rejects.toThrow();
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("takes a new space item back when leaving the collection fails", async () => {
    const space = await insertSpace("space:move-undone");
    failWrite("unrelate", from);
    await expect(moveOutOfCollection(request, space)).rejects.toThrow(
      "Fake write failure"
    );
    expect(await readCollections()).toEqual([from, kept]);
    expect(await readSpaceItems(space)).toEqual([]);
  });

  it.each([Resource.collection, Resource.space])(
    "keeps the %s addition when the source unlink committed before its response was lost",
    async (kind) => {
      const destination =
        kind === Resource.space
          ? await insertSpace("space:move-lost-response")
          : target;
      writes.intercept = async (mutation, apply) => {
        const result = await apply();
        if (isSourceUnlink(mutation)) throw new Error("Fake lost response");
        return result;
      };

      await expect(moveOutOfCollection(request, destination)).rejects.toThrow(
        "Fake lost response"
      );

      if (kind === Resource.space) {
        expect(await readSpaceItems(destination)).toEqual([noteId]);
        expect(await readCollections()).toEqual([kept]);
      } else {
        expect(await readCollections()).toEqual([kept, target]);
      }
    }
  );

  it("keeps the target while a direct unlink with a lost response can still commit", async () => {
    datafnRuntime.set({ ...get(datafnRuntime)!, mode: "sync-direct" });
    let commitUnlink: (() => Promise<unknown>) | undefined;
    writes.intercept = async (mutation, apply) => {
      if (isSourceUnlink(mutation)) {
        commitUnlink = apply;
        throw new Error("Fake transport timeout");
      }
      return apply();
    };

    await expect(moveOutOfCollection(request, target)).rejects.toThrow(
      "Fake transport timeout"
    );
    expect(await readCollections()).toEqual([from, kept, target]);

    expect(commitUnlink).toBeDefined();
    await commitUnlink?.();
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("undoes only the new space item after another writer changes an open space", async () => {
    const id = await insertSpace("space:move-concurrent");
    const prior = spaceLink("old-link", "node:removed-elsewhere");
    const concurrent = spaceLink("new-link", "node:added-elsewhere");
    await saveSpaceItems(id, [prior]);
    const space = ActiveSpaceStore.resolve(id);
    await space.init(undefined, { isRecordedInRecents: false });
    writes.intercept = async (mutation, apply) => {
      if (isSourceUnlink(mutation)) {
        const saved = (await datafn.space.select(id)) as ISpace;
        await saveSpaceItems(id, [
          ...saved.items.filter((item) => item.id !== prior.id),
          concurrent
        ]);
        throw new Error("Fake source refusal");
      }
      return apply();
    };

    await expect(moveOutOfCollection(request, id)).rejects.toThrow(
      "Fake source refusal"
    );

    expect(await readCollections()).toEqual([from, kept]);
    expect(await readSpaceItems(id)).toEqual([concurrent.resourceId]);
    expect(space.readItems().map((item) => item.id)).toEqual([concurrent.id]);
  });

  it("only leaves the source when a saved space already has the item", async () => {
    const id = await insertSpace("space:move-already-present");
    await saveSpaceItems(id, [spaceLink("existing-link", noteId)]);
    writes.intercept = async (mutation, apply) => {
      if (mutation?.id === id) throw new Error("Unexpected write to the space");
      return apply();
    };

    await moveOutOfCollection(request, id);

    expect(await readCollections()).toEqual([kept]);
    expect(await readSpaceItems(id)).toEqual([noteId]);
  });

  it("filters invalid hits from the typed space lookup", async () => {
    const id = await insertSpace("space:move-search-valid");
    spaceSearch.results = [
      {
        id: "invalid",
        resource: Resource.space,
        score: 2,
        data: { id: "invalid", label: "Example" }
      },
      {
        id,
        resource: Resource.space,
        score: 1,
        data: { id, label: "Example space" }
      }
    ];

    const targets = await queryMoveTargets("Example", request);

    expect(targets.map((item) => item.id)).toContain(id);
    expect(targets.map((item) => item.id)).not.toContain("invalid");
  });

  it.each(["", "Example"])(
    "offers other collections of its kind and spaces for the search '%s'",
    async (search) => {
      const space = await insertSpace("space:move-offered");
      await recentsStore.refresh([Resource.collection, Resource.space]);

      const targets = await queryMoveTargets(search, request);

      expect(targets.map((x: any) => x.id).sort()).toEqual([
        kept,
        target,
        space
      ]);
    }
  );
});
