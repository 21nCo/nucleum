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
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { createDatafnE2eeSetup } from "@nucleum/datafn/datafnE2ee.store";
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
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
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
const search = vi.hoisted(() => ({ isOffline: false }));

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const refusal = { ok: false, error: new Error("Fake write failure") };
  const refusable = (source: any): any =>
    new Proxy(source, {
      get(_, key) {
        if (key === "collection") return refusable(source.collection);
        if (key === "table")
          return (name: string) => refusable(source.table(name));
        if (key === "query" && search.isOffline)
          return async () => { throw new Error("Fake offline search"); };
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

const request = { item: { id: noteId }, collectionId: from };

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
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

  beforeEach(async () => {
    let tail: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request<T>(_name: string, run: () => Promise<T>) {
          const result = tail.then(run);
          tail = result.catch(() => undefined);
          return result;
        }
      }
    });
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
    search.isOffline = false;
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
    else Reflect.deleteProperty(navigator, "locks");
    await destroyNucleumDatafn();
  });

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

  it("joins the picked collection and keeps the other ones", async () => {
    await moveOutOfCollection(request, target);
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("only leaves the collection when it is in the picked one already", async () => {
    await moveOutOfCollection(request, kept);
    expect(await readCollections()).toEqual([kept]);
  });

  it("stays when joining the picked collection fails", async () => {
    failWrite("relate", target);
    await expect(moveOutOfCollection(request, target)).rejects.toThrow(
      "Fake write failure"
    );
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
          await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 100))]);
          throw new Error("Fake source refusal");
        }
        await isUndoing;
      } else if (mutation?.operation === "unrelate") {
        releaseSecond();
        await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 100))]);
      }
      return apply();
    };

    await expect(moveOutOfCollection(request, target)).rejects.toThrow("Fake source refusal");
    await second;

    expect(await readCollections()).toEqual([kept, target]);
  });

  it("ends the picker's search with the move error when the search fails", async () => {
    const error = vi.spyOn(toasts, "error").mockImplementation(() => undefined as never);
    search.isOffline = true;
    const searchTargets = libraryCommands.move_item.searchActionParams.searchCallback;

    await expect(searchTargets("Example", request)).resolves.toEqual([]);

    expect(error).toHaveBeenCalledWith("Couldn't move the item");
    expect(await readCollections()).toEqual([from, kept]);
  });

  it.each(["", "Example"])(
    "offers other collections of its kind without recents for the search '%s'",
    async (search) => {
      const targets = await queryMoveTargets(search, request);
      expect(targets.map((item) => item.id).sort()).toEqual([kept, target]);
    }
  );

  it("does not write either move without browser locking", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    await datafn.node.mutate({
      operation: "unrelate", id: noteId, relations: { collections: [kept] }
    });

    const results = await Promise.allSettled([
      moveOutOfCollection(request, target),
      moveOutOfCollection(request, target)
    ]);

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(await readCollections()).toEqual([from]);
  });

  it("keeps the destination when the unlink committed before its response was lost", async () => {
    writes.intercept = async (mutation, apply) => {
      const result = await apply();
      if (isSourceUnlink(mutation)) throw new Error("Fake lost response");
      return result;
    };

    await expect(moveOutOfCollection(request, target)).rejects.toThrow("Fake lost response");
    expect(await readCollections()).toEqual([kept, target]);
  });
});

describe("moving in a synced account", () => {
  let cloud = {
    dataMode: UserDataMode.CLOUD,
    userId: "test-move",
    sessionType: UserSessionType.RETURNING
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
        for (const resource of ["collection", "node"]) {
          expect(await runtime.storage?.getHydrationState(resource)).toBe("ready");
        }
      }, { timeout: 8000 });
    }
    return runtime;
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
        { mutation: { id: target, operation: "relate", relations: { items: [{ $ref: noteId }] } } },
        { mutation: { id: noteId, operation: "unrelate", relations: { collections: [from] } } }
      ]
    }]);
    expect(await readCollections()).toEqual([kept, target]);
  });

  it("moves a note when the synced collection kind is encrypted", async () => {
    await createDatafnE2eeSetup(
      ["Test", "move", "passphrase", "1!"].join("-"),
      `user:${cloud.userId}`
    );
    await connect(true);
    await seedMoveRecords();

    await moveOutOfCollection(request, target);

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
      await server.router.handle(new Request(req.url.replace(/transact$/, "mutation"), {
        method: "POST",
        headers: req.headers,
        body: JSON.stringify({ resource: Resource.collection, version: 1, operation: "trash", id: target })
      }));
      return undefined;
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

  it("rereads a direct collection list whose earlier query returns after the move", async () => {
    await connect(false);
    await seedMoveRecords();
    const sourceList = collectionItemsStore(from, Resource.node)!;
    let releaseRead = () => {};
    const held = new Promise<void>((resolve) => { releaseRead = resolve; });
    let reads = 0;
    let hasSnapshot = false;
    intercept = async (req) => {
      if (!req.url.endsWith("/query") || (await req.json()).resource !== Resource.node) return;
      if (++reads !== 1) return;
      const response = await server.router.handle(req);
      hasSnapshot = true;
      await held;
      return response;
    };
    const unsubscribe = sourceList.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(hasSnapshot).toBe(true));
      await moveOutOfCollection(request, target);
      releaseRead();
      await vi.waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
      expect(get(sourceList).data).toEqual([]);
    } finally {
      releaseRead();
      unsubscribe();
    }
  });

  it("refreshes the source when the server commits and the reply is lost", async () => {
    await connect(false);
    await seedMoveRecords();
    const sourceList = collectionItemsStore(from, Resource.node)!;
    const unsubscribe = sourceList.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(get(sourceList).data).toMatchObject([{ id: noteId }]));
      intercept = async (req) => {
        if (!req.url.endsWith("/transact")) return;
        const response = await server.router.handle(req);
        if (!(await response.clone().json()).result?.ok) return response;
        return new Response("Example gateway timeout", { status: 504 });
      };
      await expect(moveOutOfCollection(request, target)).rejects.toBeDefined();
      expect(get(sourceList).data).toEqual([]);
      expect(await readCollections()).toEqual([kept, target]);
    } finally {
      unsubscribe();
    }
  });

  it("refreshes both lists after a pre-commit pull outlasts the old deadline", async () => {
    await connect(false);
    await seedMoveRecords();
    await connect(true);
    const sourceList = collectionItemsStore(from, Resource.node)!;
    const targetList = collectionItemsStore(target, Resource.node)!;
    const unsubscribeSource = sourceList.subscribe(() => {});
    const unsubscribeTarget = targetList.subscribe(() => {});
    let releasePull = () => {};
    const held = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    let isHeld = false;
    intercept = async (req) => {
      if (req.url.endsWith("/transact")) {
        void datafn.sync.pullNow();
        await vi.waitFor(() => expect(isHeld).toBe(true));
        setTimeout(releasePull, 3000);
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
      await vi.waitFor(() => {
        expect(get(sourceList).data).toEqual([]);
        expect(get(targetList).data).toMatchObject([{ id: noteId }]);
      }, { timeout: 6500 });
      expect(await readCollections()).toEqual([kept, target]);
    } finally {
      releasePull();
      unsubscribeSource();
      unsubscribeTarget();
    }
  });

  it("shows the move in both lists when another pull is running at the commit", async () => {
    await connect(false);
    await seedMoveRecords();
    await connect(true);
    const sourceList = collectionItemsStore(from, Resource.node)!;
    const targetList = collectionItemsStore(target, Resource.node)!;
    const unsubscribeSource = sourceList.subscribe(() => {});
    const unsubscribeTarget = targetList.subscribe(() => {});
    let releasePull = () => {};
    const held = new Promise<void>((resolve) => { releasePull = resolve; });
    let isHeld = false;
    intercept = async (req) => {
      if (req.url.endsWith("/transact")) {
        await vi.waitFor(() => {
          void datafn.sync.pullNow();
          expect(isHeld).toBe(true);
        });
        setTimeout(releasePull, 300);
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
      expect(get(targetList).data).toMatchObject([{ id: noteId }]);
      expect(await readCollections()).toEqual([kept, target]);
    } finally {
      releasePull();
      unsubscribeSource();
      unsubscribeTarget();
    }
  });

  it("shows a move that follows another one at once", async () => {
    await connect(false);
    await seedMoveRecords();
    await connect(true);

    await moveOutOfCollection(request, target);
    await moveOutOfCollection({ ...request, collectionId: target }, from);

    expect(await readCollections()).toEqual([from, kept]);
  });
});
