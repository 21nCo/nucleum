import "fake-indexeddb/auto";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
import { Product } from "@nucleum/client/config/product.type";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType
} from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn,
  pullDatafnNow
} from "@nucleum/datafn/datafn.store";
import {
  clearCachedDatafnE2eeState,
  createDatafnE2eeSetup
} from "@nucleum/datafn/datafnE2ee.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { collectionItemsStore } from "@nucleum/features/collections/collection.store";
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
import { libraryCommands } from "@nucleum/surfaces/library/global-commands";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { startMemorySyncServer } from "../../../services/account/src/testing/memory-sync-server";

vi.hoisted(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});
const writes = vi.hoisted(() => ({
  isRefused: (_mutation: any): boolean => false,
  intercept: async (_mutation: any, apply: () => Promise<unknown>) => apply()
}));
const spaceSearch = vi.hoisted(() => ({
  results: undefined as unknown[] | undefined,
  isOffline: false
}));
const spaceRead = vi.hoisted(() => ({
  intercept: async (read: () => Promise<unknown>) => read()
}));

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const refusal = { ok: false, error: new Error("Fake write failure") };
  const refusable = (source: any, isSpace = false): any =>
    new Proxy(source, {
      get(_, key) {
        if (key === "table")
          return (name: string) => refusable(source.table(name));
        if (key === "space") return refusable(source.space, true);
        if (isSpace && key === "select") {
          return (...args: unknown[]) => spaceRead.intercept(() => source.select(...args));
        }
        if (key === "search") {
          return (input: { resources?: string[] }) =>
            spaceSearch.isOffline
              ? Promise.reject(new Error("Fake offline search"))
              : input.resources?.includes("space") && spaceSearch.results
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

const request = { item: { id: noteId, label: "Example note" }, collectionId: from };
const spaceId = "space:move-target";

async function seedMoveRecords() {
  for (const [id, resource] of [
    [from, "node"],
    [kept, "node"],
    [target, "node"],
    [objectives, "objective"]
  ]) {
    await datafn.collection.mutate({
      operation: "insert",
      id,
      record: { label: `Example ${id.split("-")[1]}`, type: "TYPED", resource }
    });
  }
  await datafn.node.mutate([
    {
      operation: "insert",
      id: noteId,
      record: { label: "Example note", body: "", contentType: NodeType.NODULAR_MARKDOWN }
    },
    {
      operation: "relate",
      id: noteId,
      relations: { collections: [from, kept] }
    }
  ]);
}

async function readCollections() {
  const result = await datafn.node.relation("collections").query(noteId, { select: ["id"] });
  return result.data.map((record) => record.id).sort();
}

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
  beforeEach(async () => {
    appStore.set({ ...get(appStore), product: Product.NUCLEUM });
    await initializeNucleumDatafn({
      product: Product.NUCLEUM,
      account: { dataMode: UserDataMode.LOCAL, userId: "resource-move-test" },
      dapId: "resource-move-dap",
      env: `test-${crypto.randomUUID()}`
    });
    await seedMoveRecords();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    writes.isRefused = () => false;
    writes.intercept = async (_, apply) => apply();
    spaceSearch.results = undefined;
    spaceSearch.isOffline = false;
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

  /** Resolves when `task` settles, or after a wait that shows it is held back. */
  const settledOrHeld = (task: Promise<unknown> | undefined) =>
    Promise.race([task?.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 300))]);

  it("keeps an edit another tab saves while a failed move is undone", async () => {
    const id = await insertSpace("space:move-undo-race");
    const otherTab = new ActiveSpaceStore(id);
    const edit = spaceLink("other-tab-link", "node:other-tab");
    let isUndoing = false;
    let otherSave: Promise<unknown> | undefined;
    writes.intercept = async (mutation, apply) => {
      if (isSourceUnlink(mutation)) {
        isUndoing = true;
        throw new Error("Fake source refusal");
      }
      if (isUndoing && !otherSave && mutation?.id === id) {
        otherSave = otherTab.appendItems([edit]);
        await settledOrHeld(otherSave);
      }
      return apply();
    };

    await expect(moveOutOfCollection(request, id)).rejects.toThrow("Fake source refusal");
    await otherSave;

    expect(await readSpaceItems(id)).toEqual([edit.resourceId]);
    expect(await readCollections()).toEqual([from, kept]);
  });

  it("keeps the target of a move that overlaps a failed one", async () => {
    let unlinks = 0;
    let second: Promise<void> | undefined;
    let releaseSecond = () => {};
    const isUndoing = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    writes.intercept = async (mutation, apply) => {
      if (isSourceUnlink(mutation)) {
        if (++unlinks === 1) {
          second = moveOutOfCollection(request, target);
          await settledOrHeld(second);
          throw new Error("Fake source refusal");
        }
        await isUndoing;
      } else if (mutation?.operation === "unrelate") {
        releaseSecond();
        await settledOrHeld(second);
      }
      return apply();
    };

    await expect(moveOutOfCollection(request, target)).rejects.toThrow("Fake source refusal");
    await second;

    expect(await readCollections()).toEqual([kept, target]);
  });

  it("shows an item the saved space already had in an open view", async () => {
    const id = await insertSpace("space:move-stale-view");
    const space = ActiveSpaceStore.resolve(id);
    await space.init(undefined, { isRecordedInRecents: false });
    const existing = { ...spaceLink("existing-link", noteId), label: "Renamed link" };
    await saveSpaceItems(id, [existing]);

    await moveOutOfCollection(request, id);
    expect(space.readItems()).toMatchObject([existing]);
    await space.addSection({ label: "Later edit" });

    expect(await readSpaceItems(id)).toEqual([noteId]);
    expect(await readCollections()).toEqual([kept]);
  });

  it("ends the picker's search with the move error when the search fails", async () => {
    const error = vi.spyOn(toasts, "error").mockImplementation(() => undefined as never);
    spaceSearch.isOffline = true;
    const search = libraryCommands.move_item.searchActionParams.searchCallback;

    await expect(search("Example", request)).resolves.toEqual([]);

    expect(error).toHaveBeenCalledWith("Couldn't move the item");
    expect(await readCollections()).toEqual([from, kept]);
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

describe("moving in a synced account", () => {
  let cloud = {
    dataMode: UserDataMode.CLOUD,
    userId: "test-move",
    sessionType: UserSessionType.RETURNING
  };
  const heading: ISpaceNavItem = {
    id: "other",
    type: SpaceNavItemType.SECTION,
    label: "Saved edit",
    children: []
  };
  let server: Awaited<ReturnType<typeof startMemorySyncServer>>;
  let transactions: Array<{ atomic: boolean; steps: { mutation: { id: string; operation: string; if?: object } }[] }>;
  let intercept: (req: Request) => Promise<Response | undefined>;
  let env: string;
  let previousAccount: ReturnType<typeof account.get>;
  let writes: string[];

  async function connect(isOfflinabilityEnabled: boolean, isOffline = false) {
    const runtime = await initializeNucleumDatafn({
      product: Product.NUCLEUM,
      account: cloud,
      dapId: "test-move-device",
      env,
      isOfflinabilityEnabled,
      isOffline
    });
    if (runtime.mode === "sync") {
      await vi.waitFor(async () => {
        for (const resource of ["collection", "node", "space"]) {
          expect(await runtime.storage?.getHydrationState(resource)).toBe("ready");
        }
      }, { timeout: 8000 });
    }
    return runtime;
  }

  async function saveTargetSpace(items: ISpaceNavItem[] = [], id = spaceId) {
    const result = await datafn.space.mutate({
      operation: "merge",
      id,
      record: { label: "Example space", view: "sidenav", items }
    });
    expect(result).toMatchObject({ ok: true });
  }

  beforeEach(async () => {
    previousAccount = account.get();
    cloud = { ...cloud, userId: `test-move-${crypto.randomUUID()}` };
    account.set(cloud);
    server = await startMemorySyncServer(`user:${cloud.userId}`);
    env = `test-${crypto.randomUUID()}`;
    transactions = [];
    writes = [];
    intercept = async () => undefined;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const endpoint = new URL(request.url).pathname.split("/").at(-1)!;
      if (endpoint === "transact") transactions.push(await request.clone().json());
      if (["mutation", "transact", "push"].includes(endpoint)) writes.push(endpoint);
      return (await intercept(request.clone())) ?? server.router.handle(request);
    });
  });

  afterEach(async () => {
    await destroyNucleumDatafn();
    await clearCachedDatafnE2eeState();
    await server.close();
    account.set(previousAccount);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([false, true])("moves a note in one transaction and reads both collections (offline copy %s)", async (isOfflinableEnabled) => {
    await connect(false);
    await seedMoveRecords();
    if (isOfflinableEnabled) await connect(true);
    writes.length = 0;

    await moveOutOfCollection(request, target);

    expect(writes).toEqual(["transact"]);
    expect(transactions).toMatchObject([{
      atomic: true,
      steps: [
        { mutation: { id: noteId, operation: "relate", relations: { collections: [{ $ref: target }] } } },
        { mutation: { id: noteId, operation: "unrelate", relations: { collections: [from] } } }
      ]
    }]);
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("refuses an offline move before staging either membership", async () => {
    await connect(false);
    await seedMoveRecords();
    await connect(true);
    const offline = await connect(true, true);
    writes.length = 0;

    await expect(moveOutOfCollection(request, target)).rejects.toThrow();

    expect(writes).toEqual([]);
    expect(await offline.storage?.changelogList({ includeDeferred: true })).toEqual([]);
    expect(await readCollections()).toEqual([from, kept]);
  });

  it.each([false, true])("refreshes both open collection lists after a move (offline copy %s)", async (isOfflinableEnabled) => {
    await connect(false);
    await seedMoveRecords();
    if (isOfflinableEnabled) await connect(true);
    const sourceList = collectionItemsStore(from, Resource.node)!;
    const targetList = collectionItemsStore(target, Resource.node)!;
    const unsubscribeSource = sourceList.subscribe(() => {});
    const unsubscribeTarget = targetList.subscribe(() => {});
    try {
      await vi.waitFor(() => {
        expect(get(sourceList).data).toMatchObject([{ id: noteId }]);
        expect(get(targetList).data).toEqual([]);
      });

      await moveOutOfCollection(request, target);

      expect(get(sourceList).data).toEqual([]);
      expect(get(targetList).data).toMatchObject([{ id: noteId }]);
    } finally {
      unsubscribeSource();
      unsubscribeTarget();
    }
  });

  it("leaves neither half queued when the server rejects the destination", async () => {
    await connect(false);
    await seedMoveRecords();
    const runtime = await connect(true);
    intercept = async (req) => {
      if (!req.url.endsWith("/transact")) return undefined;
      const body = await req.json();
      body.steps[0].mutation.relations.collections[0].$ref = "collection:missing";
      return server.router.handle(new Request(req, { body: JSON.stringify(body) }));
    };
    writes.length = 0;

    await expect(moveOutOfCollection(request, target)).rejects.toMatchObject({
      code: "TRANSACTION_ROLLED_BACK"
    });
    expect(writes).toEqual(["transact"]);
    expect(await runtime.storage?.changelogList({ includeDeferred: true })).toEqual([]);
    expect(await readCollections()).toEqual([from, kept]);
  });

  it.each([[429, "RATE_LIMITED"], [403, "FORBIDDEN"]] as const)(
    "leaves both memberships intact after an HTTP %s refusal",
    async (status, code) => {
      await connect(false);
      await seedMoveRecords();
      intercept = async (req) =>
        req.url.endsWith("/transact")
          ? Response.json({ ok: false, error: { code, message: "Move refused" } }, { status })
          : undefined;
      writes.length = 0;

      await expect(moveOutOfCollection(request, target)).rejects.toMatchObject({ code });
      expect(writes).toEqual(["transact"]);
      expect(await readCollections()).toEqual([from, kept]);
    }
  );

  it("keeps the destination when one of two overlapping moves loses its response", async () => {
    await connect(false);
    await seedMoveRecords();
    let committed = false;
    let releaseReply = () => {};
    const reply = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    intercept = async (req) => {
      if (!req.url.endsWith("/transact") || transactions.length !== 1) return undefined;
      const response = await server.router.handle(req);
      if (!(await response.clone().json()).result?.ok) return response;
      committed = true;
      await reply;
      return new Response("Example gateway timeout", { status: 504 });
    };
    writes.length = 0;
    const firstError = moveOutOfCollection(request, target).catch((error) => error);
    try {
      await vi.waitFor(() => expect(committed).toBe(true));
      await moveOutOfCollection(request, target);
    } finally {
      releaseReply();
      expect(await firstError).toBeInstanceOf(Error);
    }

    expect(writes).toEqual(["transact", "transact"]);
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("rolls back the destination when the account server refuses the second step", async () => {
    await connect(false);
    await seedMoveRecords();
    await saveTargetSpace();
    intercept = async (req) => {
      if (!req.url.endsWith("/transact")) return undefined;
      const body = await req.json();
      body.steps[1].mutation.if = { label: "Different title" };
      return server.router.handle(new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(body) }));
    };

    await expect(moveOutOfCollection(request, spaceId)).rejects.toMatchObject({ code: "TRANSACTION_ROLLED_BACK" });
    expect(await readCollections()).toEqual([from, kept]);
    expect((await datafn.space.select(spaceId))?.items).toEqual([]);
  });

  it("retries a real guard conflict against the newly saved space tree", async () => {
    await connect(false);
    await seedMoveRecords();
    await saveTargetSpace();
    let conflictingResult: unknown;
    intercept = async (req) => {
      if (!req.url.endsWith("/transact") || transactions.length !== 1) return undefined;
      const timestamp = (await datafn.space.select(spaceId))?.updatedAt;
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Number(timestamp)));
      await saveTargetSpace([heading]);
      const response = await server.router.handle(req);
      conflictingResult = await response.clone().json();
      return response;
    };

    await moveOutOfCollection(request, spaceId);

    expect(conflictingResult).toMatchObject({
      result: { ok: false, results: [{ error: { code: "CONFLICT" } }] }
    });
    expect(transactions).toHaveLength(2);
    expect((await datafn.space.select(spaceId))?.items).toMatchObject([heading, { resourceId: noteId }]);
    expect(await readCollections()).toEqual([kept]);
  });

  it("moves into an encrypted space after an edit from the same hydrated device", async () => {
    await createDatafnE2eeSetup(["Test", "phrase", "1!"].join("-"), `user:${cloud.userId}`);
    const runtime = await connect(true);
    await seedMoveRecords();
    await saveTargetSpace();
    await vi.waitFor(async () => {
      expect(await runtime.storage?.changelogList()).toEqual([]);
    });
    await pullDatafnNow();
    await saveTargetSpace([heading]);

    const replies: unknown[] = [];
    intercept = async (req) => {
      if (!req.url.endsWith("/transact")) return undefined;
      const response = await server.router.handle(req);
      const { result } = await response.clone().json();
      replies.push({
        code: result?.error?.code,
        firstStep: result?.results?.[0]?.error
      });
      return response;
    };
    try {
      await moveOutOfCollection(request, spaceId);
    } catch (error) {
      const response = await server.router.handle(new Request("https://datafn.test/datafn/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource: "space", version: 1, filters: { id: spaceId } })
      }));
      const { result } = await response.json();
      throw new Error(JSON.stringify({
        error: (error as Error).message,
        guards: transactions.map(({ steps }) => steps[0]?.mutation.if),
        replies,
        storedUpdatedAt: result?.data?.[0]?.updatedAt,
        localUpdatedAt: Number((await datafn.space.select(spaceId))?.updatedAt),
        pending: (await runtime.storage?.changelogList({ includeDeferred: true }))?.length,
        collections: await readCollections()
      }), { cause: error });
    }

    expect(transactions).toHaveLength(1);
    expect((await datafn.space.select(spaceId))?.items).toMatchObject([heading, { resourceId: noteId }]);
    expect(await readCollections()).toEqual([kept]);
  });

  it.each([Resource.collection, Resource.space])(
    "keeps the item in a %s it leaves just before the move commits",
    async (kind) => {
      await connect(false);
      await seedMoveRecords();
      const existing = {
        id: "existing-link",
        type: SpaceNavItemType.RESOURCE,
        label: "Renamed link",
        resourceId: noteId,
        resourceType: Resource.node
      } as ISpaceNavItem;
      await saveTargetSpace([existing]);
      intercept = async (req) => {
        if (!req.url.endsWith("/transact") || transactions.length !== 1) return undefined;
        if (kind === Resource.collection) {
          await datafn.node.mutate({ operation: "unrelate", id: noteId, relations: { collections: [kept] } });
        } else {
          const timestamp = (await datafn.space.select(spaceId))?.updatedAt;
          await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Number(timestamp)));
          await saveTargetSpace([]);
        }
        return undefined;
      };

      await moveOutOfCollection(request, kind === Resource.space ? spaceId : kept);

      expect(await readCollections()).toEqual([kept]);
      if (kind === Resource.space) {
        expect((await datafn.space.select(spaceId))?.items).toMatchObject([{ resourceId: noteId }]);
      }
    }
  );

  it("shows an item another device put in an open space and keeps it on the next edit", async () => {
    await connect(false);
    await seedMoveRecords();
    await saveTargetSpace();
    const space = ActiveSpaceStore.resolve(spaceId);
    await space.init(undefined, { isRecordedInRecents: false });
    const existing = {
      id: "existing-link",
      type: SpaceNavItemType.RESOURCE,
      label: "Renamed link",
      resourceId: noteId,
      resourceType: Resource.node
    } as ISpaceNavItem;
    await saveTargetSpace([existing]);

    await moveOutOfCollection(request, spaceId);
    expect(space.readItems()).toMatchObject([existing]);
    await space.addSection({ label: "Later edit" });

    expect((await datafn.space.select(spaceId))?.items).toMatchObject([existing, { label: "Later edit" }]);
    expect(await readCollections()).toEqual([kept]);
  });

  it("keeps the committed item when a space was still loading during the move", async () => {
    await connect(false);
    await seedMoveRecords();
    const id = "space:move-while-loading";
    await datafn.space.mutate({
      operation: "insert", id, record: { label: "Loading space", view: "sidenav", items: [] }
    });
    const stale = await datafn.space.select(id);
    let releaseRead = () => {};
    const held = new Promise<void>((resolve) => { releaseRead = resolve; });
    let reads = 0;
    spaceRead.intercept = async () => {
      if (++reads === 1) await held;
      return stale;
    };
    const space = ActiveSpaceStore.resolve(id);
    const loading = space.init(undefined, { isRecordedInRecents: false });
    try {
      await moveOutOfCollection(request, id);
    } finally {
      spaceRead.intercept = async (read) => read();
      releaseRead();
      await loading;
    }

    expect(space.readItems()).toMatchObject([{ resourceId: noteId }]);
    expect(await readCollections()).toEqual([kept]);
  });

  it("reads committed memberships after a pull that was already running", async () => {
    await connect(false);
    await seedMoveRecords();
    await connect(true);
    const sourceList = collectionItemsStore(from, Resource.node)!;
    const unsubscribe = sourceList.subscribe(() => {});
    let releasePull = () => {};
    const held = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    let isHeld = false;
    intercept = async (req) => {
      if (req.url.endsWith("/transact")) {
        void datafn.sync.pullNow();
        await vi.waitFor(() => expect(isHeld).toBe(true));
        setTimeout(releasePull, 200);
        return undefined;
      }
      if (!req.url.endsWith("/pull") || isHeld || transactions.length === 0) return undefined;
      const response = await server.router.handle(req);
      isHeld = true;
      await held;
      return response;
    };
    try {
      await vi.waitFor(() => expect(get(sourceList).data).toMatchObject([{ id: noteId }]));
      await moveOutOfCollection(request, target);

      expect(isHeld).toBe(true);
      expect(get(sourceList).data).toEqual([]);
      expect(await readCollections()).toEqual([kept, target]);
    } finally {
      unsubscribe();
    }
  });

  it.each([false, true])("moves into a space without touching other spaces on this device (encrypted %s)", async (isEncrypted) => {
    const otherSpace = "space:move-other";
    const deletedSpace = "space:move-deleted";
    if (isEncrypted) {
      await createDatafnE2eeSetup(["Test", "phrase", "1!"].join("-"), `user:${cloud.userId}`);
    }
    let runtime = await connect(isEncrypted);
    await seedMoveRecords();
    for (const id of [spaceId, otherSpace, deletedSpace]) await saveTargetSpace([], id);
    if (!isEncrypted) runtime = await connect(true);
    const storage = runtime.storage!;
    await vi.waitFor(async () => {
      expect(await storage.changelogList({ includeDeferred: true })).toEqual([]);
    });
    await pullDatafnNow();
    let isDeleted = false;
    intercept = async (req) => {
      if (req.url.endsWith("/push")) {
        return Response.json({
          ok: false,
          error: { code: "UNAVAILABLE", message: "Example push unavailable" }
        }, { status: 503 });
      }
      if (/\/(query|clone)$/.test(req.url) && !isDeleted) {
        isDeleted = true;
        await server.router.handle(new Request(new URL("mutation", req.url), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ resource: "space", version: 1, operation: "delete", id: deletedSpace })
        }));
      }
      return undefined;
    };
    await saveTargetSpace([heading], otherSpace);

    await moveOutOfCollection(request, spaceId);

    expect(isDeleted).toBe(true);
    await vi.waitFor(async () => {
      await pullDatafnNow();
      expect(await storage.getRecord("space", deletedSpace)).toBeNull();
    });
    expect(await storage.changelogList({ includeDeferred: true }))
      .toContainEqual(expect.objectContaining({
        mutation: expect.objectContaining({ id: otherSpace, resource: Resource.space })
      }));
    expect((await datafn.space.select(otherSpace))?.items).toEqual([heading]);
    expect((await datafn.space.select(spaceId))?.items).toMatchObject([{ resourceId: noteId }]);
    expect(await readCollections()).toEqual([kept]);
  });
});
