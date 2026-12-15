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
const readFocusItemsOnce = vi.hoisted(() =>
  vi.fn<() => Promise<IFocusItemsStore | null>>()
);
const focusItemsSignal = vi.hoisted(() => ({
  emit: undefined as ((items: IFocusItemsStore) => void) | undefined
}));

vi.mock(import("@nucleum/datafn/datafn.store"), async (importOriginal) => {
  const original = await importOriginal();
  const kv = new Proxy(original.datafn.kv, {
    get(target, property, receiver) {
      if (property === "get") {
        return (key: string) =>
          (key === Resource.sessionFocusItems && readFocusItemsOnce()) ||
          target.get(key);
      }
      if (property === "signal") {
        const signal: typeof target.signal = <T>(
          key: string,
          options?: Parameters<typeof target.signal<T>>[1]
        ) => {
          const source = target.signal<T>(key, options);
          if (key !== Resource.sessionFocusItems) return source;
          return new Proxy(source, {
            get(signal, property, receiver) {
              if (property !== "subscribe") {
                return Reflect.get(signal, property, receiver);
              }
              return (handler: (value: T) => void) => {
                focusItemsSignal.emit ??= (value) => handler(value as T);
                return signal.subscribe(handler);
              };
            }
          });
        };
        return signal;
      }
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
  readFocusItemsOnce.mockReset();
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

async function startWithObjectives(...ids: string[]) {
  for (const id of ids) await stores.focusItemsStore.addObjective(id);
  await stores.activeSession.startSession();
  return readRunningSessionId();
}

function readItems() {
  return datafn.kv.get<IFocusItemsStore>(Resource.sessionFocusItems);
}

async function startDespiteWriteFailure(assertStarted?: () => void) {
  try {
    expect(await stores.activeSession.startSession()).toBe(true);
    assertStarted?.();
  } finally {
    failItemBind.mockReset();
    rejectStartWrite.mockReset();
  }
}

async function readSavedFocusList() {
  const saved = await readItems();
  if (!saved) throw new Error("No saved focus items");
  return saved;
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
    const firstSession = await startWithObjectives(first, second);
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
    const nextSession = await startWithObjectives(second);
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
    const { focusItemsStore } = stores;
    const staged = "objective:staged";
    const added = "objective:added";
    await focusItemsStore.addObjective(staged);
    await expectSavedItems(null, [staged]);

    failItemBind.mockReturnValueOnce(true);
    await startDespiteWriteFailure();

    const sessionId = await readRunningSessionId();
    const savedDraft = await readItems();
    expect(savedDraft).toMatchObject({ sessionId: null });
    if (!savedDraft) throw new Error("No saved focus item draft");
    focusItemsStore.loader(savedDraft);

    await focusItemsStore.addObjective(added);
    await expectSavedItems(sessionId, [staged, added]);
  });

  it("reapplies an edit to the running list after refreshing stale items", async () => {
    const { focusItemsStore } = stores;
    const current = "objective:current";
    const added = "objective:added";
    const sessionId = await startWithObjectives(current);
    await expectSavedItems(sessionId, [current]);

    loadStaleItemsInMemory();
    await focusItemsStore.addObjective(added);

    expect(focusItemsStore.get()).toMatchObject({
      sessionId,
      items: [{ id: current }, { id: added }]
    });
    await expectSavedItems(sessionId, [current, added]);
  });

  it.each(["failure result", "rejection"] as const)(
    "retries a staged previous-owner binding on the next edit after a %s",
    async (failure) => {
      const { focusItemsStore } = stores;
      const staged = "objective:staged";
      const added = "objective:added";
      const previous = await loadPreviousItems(staged);

      if (failure === "failure result") failItemBind.mockReturnValueOnce(true);
      else {
        rejectStartWrite.mockImplementation(
          (key) => key === Resource.sessionFocusItems
        );
      }
      await startDespiteWriteFailure();

      const sessionId = await readRunningSessionId();
      const saved = await readSavedFocusList();
      expect(saved).toMatchObject({ sessionId: previous });
      focusItemsStore.loader(saved);

      expect(await focusItemsStore.addObjective(added)).toBe(true);
      await expectSavedItems(sessionId, [staged, added]);
    }
  );

  it("applies both overlapping edits after refreshing a stale list", async () => {
    const { focusItemsStore } = stores;
    const current = "objective:current";
    const removed = "objective:removed";
    const added = "objective:added";
    const sessionId = await startWithObjectives(current, removed);
    loadStaleItemsInMemory();

    await Promise.all([
      focusItemsStore.removeFocusItem(removed),
      focusItemsStore.addObjective(added)
    ]);

    await expectSavedItems(sessionId, [current, added]);
    expect(await readItems()).toMatchObject({ removedItems: [{ id: removed }] });
  });

  it.each(["original", "different owner", "different contents"] as const)(
    "checks the %s list after recreating the store following a failed start bind",
    async (list) => {
      const staged = "objective:staged";
      const added = "objective:added";
      const previous = await loadPreviousItems(staged);
      failItemBind.mockReturnValueOnce(true);
      await startDespiteWriteFailure();

      const sessionId = await readRunningSessionId();
      await expectSavedItems(previous, [staged]);
      if (list === "different owner") {
        await datafn.kv.merge(Resource.sessionFocusItems, {
          sessionId: "session:unrelated"
        });
      } else if (list === "different contents") {
        await loadPreviousItems("objective:unrelated");
      }
      const saved = await readSavedFocusList();
      const snapshot = await datafn.kv.get<IActiveSessionStore>(
        Resource.pointSessionSnapshotv2
      );
      const { FocusItemsStore } = await import("./session-items.store");
      const restored = new FocusItemsStore(
        () => {},
        () => snapshot?.currentSessionId,
        () => snapshot?.focusItemsRecoveryFingerprint
      );
      restored.loader(saved);

      const result = await restored.addObjective(added);
      if (list === "original") {
        expect(result).toBe(true);
        await expectSavedItems(sessionId, [staged, added]);
      } else {
        expect(result).toBeUndefined();
        expect(await readItems()).toEqual(saved);
      }
    }
  );

  it("keeps a removal and focus block when a signal competes with their refresh", async () => {
    const { focusItemsStore } = stores;
    const current = "objective:current";
    const removed = "objective:removed";
    const sessionId = await startWithObjectives(current, removed);
    const saved = await readSavedFocusList();
    loadStaleItemsInMemory();

    let releaseRead!: (items: IFocusItemsStore) => void;
    readFocusItemsOnce.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseRead = resolve;
      })
    );
    const block = { start: 10, end: 20 };
    const edits = [
      focusItemsStore.removeFocusItem(removed),
      focusItemsStore.appendFocusBlock(current, block)
    ];
    expect(focusItemsSignal.emit).toBeDefined();
    focusItemsSignal.emit?.(saved);
    releaseRead(saved);
    await Promise.all(edits);

    await expectSavedItems(sessionId, [current]);
    expect(await readItems()).toMatchObject({
      items: [{ id: current, blocks: [block] }],
      removedItems: [{ id: removed }]
    });
  });

  it("rebinds the staged list when restarting after finish without closing", async () => {
    const { activeSession } = stores;
    const staged = "objective:staged";
    const previous = await startWithObjectives(staged);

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
      await startDespiteWriteFailure(() => {
        expect(activeSession.get().isSessionRunning).toBe(true);
        expect(activeSession.timer).toBeDefined();
      });
    }
  );

  it.each(["task", "objective"] as const)(
    "keeps the selected focus when a persisted stale list refuses the %s",
    async (kind) => {
      const { activeSession } = stores;
      const selected = "objective:selected";
      const sessionId = await startWithObjectives(selected);
      await expectSavedItems(sessionId, [selected]);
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

function loadStaleItemsInMemory() {
  stores.focusItemsStore.loader({
    sessionId: "session:previous",
    items: [{ id: "objective:stale", tasks: [], blocks: [] }]
  });
}

async function loadPreviousItems(id: string) {
  const sessionId = "session:previous";
  const stored = await datafn.kv.merge(Resource.sessionFocusItems, {
    sessionId,
    items: [{ id, tasks: [], blocks: [] }],
    removedItems: []
  });
  expect(stored.ok).toBe(true);
  stores.focusItemsStore.loader(await readSavedFocusList());
  return sessionId;
}
