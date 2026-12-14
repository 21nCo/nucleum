import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureSessionTestHosts } from "./session-hosts.test.setup";
import type { IActiveSessionStore, IFocusItemsStore } from "./session.type";

const failItemBind = vi.hoisted(() => vi.fn<() => boolean>());
const rejectStartWrite = vi.hoisted(() => vi.fn<(resource: string) => boolean>());

vi.mock(import("@nucleum/datafn/datafn.store"), async (importOriginal) => {
  const original = await importOriginal();
  const kv = new Proxy(original.datafn.kv, {
    get(target, property, receiver) {
      if (property !== "merge") return Reflect.get(target, property, receiver);
      const merge: typeof target.merge = (key, patch, params) => {
        if (rejectStartWrite(key)) {
          return Promise.reject(new Error("test session start write rejected"));
        }
        if (
          key === Resource.sessionFocusItems &&
          typeof patch.sessionId === "string" &&
          failItemBind()
        ) {
          return Promise.resolve({
            ok: false,
            error: new Error("test item bind failed")
          });
        }
        return target.merge(key, patch, params);
      };
      return merge;
    }
  });
  const datafn = new Proxy(original.datafn, {
    get(target, property, receiver) {
      return property === "kv" ? kv : Reflect.get(target, property, receiver);
    }
  });
  return { ...original, datafn };
});

let stores: typeof import("./session.store");

beforeEach(async () => {
  configureSessionTestHosts();
  vi.stubGlobal("Notification", { permission: "granted" });
  stores = await import("./session.store");
  await initializeNucleumDatafn({
    product: Product.POINTRON,
    account: { dataMode: UserDataMode.LOCAL },
    dapId: "test-focus-item-binding",
    env: "test"
  });
});

afterEach(async () => {
  stores?.activeSession.shallowReset();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

async function readRunningSessionId() {
  const snapshot = await datafn.kv.get<IActiveSessionStore>(
    Resource.pointSessionSnapshotv2
  );
  expect(snapshot).toMatchObject({ isSessionRunning: true });
  if (!snapshot?.currentSessionId) throw new Error("No saved running session ID");
  return snapshot.currentSessionId;
}

function readItems() {
  return datafn.kv.get<IFocusItemsStore>(Resource.sessionFocusItems);
}

async function expectSavedItems(sessionId: string | null, ids: string[]) {
  await expect.poll(readItems).toMatchObject({
    sessionId,
    items: ids.map((id) => expect.objectContaining({ id }))
  });
}

describe("persisting focus item ownership", () => {
  it("binds the staged list at start, carries ownership through item edits, and rebinds on restart", async () => {
    const { activeSession, focusItemsStore } = stores;
    const first = "objective:first";
    const second = "objective:second";
    const third = "task:third";
    await focusItemsStore.addObjective(first);
    await focusItemsStore.addObjective(second);

    await activeSession.startSession();

    const firstSession = await readRunningSessionId();
    await expectSavedItems(firstSession, [first, second]);
    await focusItemsStore.addTask(third);
    await expectSavedItems(firstSession, [first, second, third]);
    await focusItemsStore.removeFocusItem(second);
    await expectSavedItems(firstSession, [first, third]);
    expect(await readItems()).toMatchObject({ removedItems: [{ id: second }] });
    await focusItemsStore.rearrangeFocusItems(third, first);
    await expectSavedItems(firstSession, [third, first]);

    await activeSession.close();
    await expectSavedItems(null, []);
    await focusItemsStore.addObjective(second);
    await activeSession.startSession();

    const nextSession = await readRunningSessionId();
    expect(nextSession).not.toBe(firstSession);
    await expectSavedItems(nextSession, [second]);
  });
});

describe("recovering focus item ownership", () => {
  beforeEach(async () => {
    await stores.activeSession.close();
    await expect
      .poll(() => datafn.kv.get(Resource.pointSessionSnapshotv2))
      .toMatchObject({ isSessionRunning: false });
    await expectSavedItems(null, []);
    await expect.poll(() => stores.activeSession.get().isSessionRunning).toBe(false);
  });

  it("binds a reloaded draft on the first edit after a failed start bind", async () => {
    const { activeSession, focusItemsStore } = stores;
    const staged = "objective:staged";
    const added = "objective:added";
    await focusItemsStore.addObjective(staged);
    await expectSavedItems(null, [staged]);

    failItemBind.mockReturnValueOnce(true);
    try {
      expect(await activeSession.startSession()).toBe(true);
    } finally {
      failItemBind.mockReset();
    }

    const sessionId = await readRunningSessionId();
    const savedDraft = await readItems();
    expect(savedDraft).toMatchObject({ sessionId: null });
    if (!savedDraft) throw new Error("No saved focus item draft");
    focusItemsStore.loader(savedDraft);

    await focusItemsStore.addObjective(added);
    await expectSavedItems(sessionId, [staged, added]);
  });

  it("reapplies an edit to the running list after refreshing stale items", async () => {
    const { activeSession, focusItemsStore } = stores;
    const current = "objective:current";
    const added = "objective:added";
    await focusItemsStore.addObjective(current);
    await activeSession.startSession();
    const sessionId = await readRunningSessionId();
    await expectSavedItems(sessionId, [current]);

    focusItemsStore.loader({
      sessionId: "session:previous",
      items: [{ id: "objective:stale", tasks: [], blocks: [] }]
    });
    await focusItemsStore.addObjective(added);

    expect(focusItemsStore.get()).toMatchObject({
      sessionId,
      items: [{ id: current }, { id: added }]
    });
    await expectSavedItems(sessionId, [current, added]);
  });

  it("rebinds the staged list when restarting after finish without closing", async () => {
    const { activeSession, focusItemsStore } = stores;
    const staged = "objective:staged";
    await focusItemsStore.addObjective(staged);
    await activeSession.startSession();
    const previous = await readRunningSessionId();

    await activeSession.finishSession();
    expect(activeSession.get().isSessionRunning).toBe(false);
    await expectSavedItems(previous, [staged]);
    await activeSession.startSession();

    const current = await readRunningSessionId();
    expect(current).not.toBe(previous);
    await expectSavedItems(current, [staged]);
  });

  it("rebinds a previous owner's list restored from persistence at start", async () => {
    const { activeSession } = stores;
    const staged = "objective:restored";
    const previous = await loadPreviousItems(staged);

    await activeSession.startSession();

    const current = await readRunningSessionId();
    expect(current).not.toBe(previous);
    await expectSavedItems(current, [staged]);
  });

  it.each([Resource.pointSessionSnapshotv2, Resource.sessionFocusItems])(
    "keeps the timer running when the start write to %s rejects",
    async (resource) => {
      const { activeSession } = stores;
      rejectStartWrite.mockImplementation((key) => key === resource);
      try {
        expect(await activeSession.startSession()).toBe(true);
        expect(activeSession.get().isSessionRunning).toBe(true);
        expect(activeSession.timer).toBeDefined();
      } finally {
        rejectStartWrite.mockReset();
      }
    }
  );

  it.each(["task", "objective"] as const)(
    "keeps the selected focus when a persisted stale list refuses the %s",
    async (kind) => {
      const { activeSession, focusItemsStore } = stores;
      const selected = "objective:selected";
      await focusItemsStore.addObjective(selected);
      await activeSession.startSession();
      await expectSavedItems(await readRunningSessionId(), [selected]);
      expect(activeSession.get().currentFocusItem?.id).toBe(selected);

      const stale = "objective:stale";
      const previous = await loadPreviousItems(stale);
      if (kind === "task") await activeSession.focusTask("task:refused");
      else await activeSession.focusObjective("objective:refused");

      expect(activeSession.get().currentFocusItem?.id).toBe(selected);
      await expectSavedItems(previous, [stale]);
    }
  );
});

async function loadPreviousItems(id: string) {
  const sessionId = "session:previous";
  const stored = await datafn.kv.merge(Resource.sessionFocusItems, {
    sessionId,
    items: [{ id, tasks: [], blocks: [] }],
    removedItems: []
  });
  expect(stored.ok).toBe(true);
  const saved = await readItems();
  if (!saved) throw new Error("No saved focus items");
  stores.focusItemsStore.loader(saved);
  return sessionId;
}
