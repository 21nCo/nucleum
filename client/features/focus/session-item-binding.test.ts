import "fake-indexeddb/auto";
import { get } from "svelte/store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance
} from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { configureSessionTestHosts } from "./session-hosts.test.setup";
import type { IActiveSessionStore, IFocusItemsStore } from "./session.type";
import { SessionState } from "./sessionState.enum";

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
  toasts.reset();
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

async function startWithSelectedFocus() {
  const selected = "objective:selected";
  const sessionId = await startWithObjectives(selected);
  return { selected, sessionId };
}

function expectNoErrorToast() {
  expect(get(toasts).some(({ type }) => type === AlertType.ERROR)).toBe(false);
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

async function startWithFailedWrite(arm: () => void) {
  arm();
  await startDespiteWriteFailure();
  return readRunningSessionId();
}

async function readSavedFocusList() {
  const saved = await readItems();
  if (!saved) throw new Error("No saved focus items");
  return saved;
}

async function reloadSavedItems(expectedOwner: string | null) {
  const saved = await readItems();
  expect(saved).toMatchObject({ sessionId: expectedOwner });
  if (!saved) throw new Error("No saved focus items");
  stores.focusItemsStore.loader(saved);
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

    const sessionId = await startWithFailedWrite(() =>
      failItemBind.mockReturnValueOnce(true)
    );
    await reloadSavedItems(null);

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

      const sessionId = await startWithFailedWrite(() => {
        if (failure === "failure result") failItemBind.mockReturnValueOnce(true);
        else {
          rejectStartWrite.mockImplementation(
            (key) => key === Resource.sessionFocusItems
          );
        }
      });
      await reloadSavedItems(previous);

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
      const sessionId = await startWithFailedWrite(() =>
        failItemBind.mockReturnValueOnce(true)
      );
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
      const { selected, sessionId } = await startWithSelectedFocus();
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

  it.each([
    { action: "stop", run: () => stores.activeSession.stopCurrentFocusItem() },
    { action: "switch", run: () => stores.activeSession.startTask("objective:next") },
    { action: "quick switch", run: () => stores.activeSession.quickStart("objective:next") },
    { action: "finish", run: () => stores.activeSession.finishSession() },
    {
      action: "finish after expiry",
      prepare: () => stores.activeSession.prefinishSession(),
      run: () => stores.activeSession.finishSession({ isClose: true })
    },
    { action: "remove", run: () => stores.activeSession.removeFocusItem("objective:selected") }
  ])("preserves the active block when $action is refused", async ({ prepare, run }) => {
    const { activeSession, currentFocusItem } = stores;
    const { selected, sessionId } = await startWithSelectedFocus();
    const originalFocus = get(currentFocusItem);
    expect(originalFocus?.id).toBe(selected);
    await loadPreviousItems("objective:unrelated");
    const foreignItems = await readSavedFocusList();
    prepare?.();
    const before = activeSession.get();

    await run();

    expect(get(currentFocusItem)).toEqual(originalFocus);
    expect(activeSession.get()).toMatchObject({
      currentSessionId: sessionId,
      currentFocusItem: originalFocus,
      state: before.state,
      isSessionRunning: before.isSessionRunning
    });
    expect(await datafn.kv.get(Resource.pointSessionSnapshotv2)).toMatchObject({
      currentSessionId: sessionId,
      currentFocusItem: originalFocus
    });
    expect(await readItems()).toEqual(foreignItems);
    expect(get(toasts)).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: AlertType.ERROR })])
    );
  });

  it("archives the current block when removal succeeds on retry", async () => {
    const { activeSession, currentFocusItem, focusItemsStore } = stores;
    const { selected, sessionId } = await startWithSelectedFocus();
    const focus = get(currentFocusItem);
    expect(focus?.id).toBe(selected);

    failItemBind.mockReturnValueOnce(true);
    expect(await activeSession.removeFocusItem(selected)).toBe(false);
    expect(get(currentFocusItem)).toEqual(focus);
    expect(focusItemsStore.get().items.map(({ id }) => id)).toEqual([selected]);
    await expectSavedItems(sessionId, [selected]);

    expect(await activeSession.removeFocusItem(selected)).toBe(true);
    expect(get(currentFocusItem)).toBeUndefined();
    expect(await readItems()).toMatchObject({
      sessionId,
      items: [],
      removedItems: [
        { id: selected, blocks: [{ start: focus?.start, end: expect.any(Number) }] }
      ]
    });
  });

  it.each(["failed", "rejected"] as const)(
    "keeps an added item out of the list when its write %s",
    async (failure) => {
      const { activeSession, focusItemsStore } = stores;
      const { selected, sessionId } = await startWithSelectedFocus();
      const before = await readSavedFocusList();
      if (failure === "failed") failItemBind.mockReturnValueOnce(true);
      else rejectStartWrite.mockImplementationOnce(
        (key) => key === Resource.sessionFocusItems
      );

      expect(await focusItemsStore.addNewTask("Test task", selected)).toEqual([]);
      expect(focusItemsStore.get().items).toEqual(before.items);
      expect(await readItems()).toEqual(before);
      expect(activeSession.get().currentFocusItem?.id).toBe(selected);
      expect(get(toasts)).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: AlertType.ERROR })])
      );

      const added = await focusItemsStore.addNewTask("Test task", selected);
      expect(added).toHaveLength(1);
      await expectSavedItems(sessionId, [selected, added[0].id.toString()]);
    }
  );

  it("keeps a failed task out of an overlapping objective save", async () => {
    const { focusItemsStore } = stores;
    const { selected, sessionId } = await startWithSelectedFocus();
    const other = "objective:other";
    failItemBind.mockReturnValueOnce(true);

    const [task, saved] = await Promise.all([
      focusItemsStore.addNewTask("Test task", selected),
      focusItemsStore.addObjective(other)
    ]);

    expect(task).toEqual([]);
    expect(saved).toBe(true);
    await expectSavedItems(sessionId, [selected, other]);
    expect((await readSavedFocusList()).items[0].tasks).toEqual([]);
  });

  it("keeps the timer idle when the quick-start objective write fails", async () => {
    const { activeSession, currentFocusItem } = stores;
    rejectStartWrite.mockImplementationOnce(
      (key) => key === Resource.sessionFocusItems
    );

    await activeSession.quickStart("objective:failed");

    expect(activeSession.get().isSessionRunning).toBe(false);
    expect(get(currentFocusItem)).toBeUndefined();
    expect(await datafn.kv.get(Resource.pointSessionSnapshotv2)).toMatchObject({
      isSessionRunning: false
    });
  });

  it.each([
    { outcome: "fails", saveFails: true },
    { outcome: "succeeds", saveFails: false }
  ])("handles regular Start while the Quick Focus save $outcome", async ({ saveFails }) => {
    const { activeSession } = stores;
    const objective = "objective:quick";
    if (saveFails) {
      rejectStartWrite.mockImplementationOnce(
        (key) => key === Resource.sessionFocusItems
      );
    }

    const quickStart = activeSession.quickStart(objective);
    const regularStart = activeSession.startSession();

    expect(await quickStart).toBe(saveFails ? undefined : true);
    expect(await regularStart).toBe(saveFails);
    const sessionId = await readRunningSessionId();
    expect(await datafn.kv.get(Resource.pointSessionSnapshotv2)).toMatchObject({
      isQuickStartOn: !saveFails
    });
    await expectSavedItems(sessionId, saveFails ? [] : [objective]);
  });

  it("binds the saved draft and applies pending additions when a session starts", async () => {
    const { activeSession, focusItemsStore } = stores;
    const writes = focusItemsStore as unknown as {
      persistItems(patch: Partial<IFocusItemsStore>): ReturnType<typeof datafn.kv.merge>;
    };
    let reportEntered!: () => void;
    const entered = new Promise<void>((resolve) => { reportEntered = resolve; });
    let releaseWrite!: () => void;
    const released = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const write = vi.spyOn(writes, "persistItems").mockImplementationOnce(async () => {
      reportEntered();
      await released;
      return { ok: false, error: new Error("test item write failed") };
    });
    try {
      const failedTask = focusItemsStore.addNewTask("Test task");
      await entered;
      const start = activeSession.startSession();
      const objective = "objective:queued";
      const added = focusItemsStore.addObjective(objective);
      releaseWrite();

      expect(await failedTask).toEqual([]);
      expect(await start).toBe(true);
      expect(await added).toBe(true);
      const sessionId = await readRunningSessionId();
      await expectSavedItems(sessionId, [objective]);
      expect(activeSession.get().currentFocusItem).toBeUndefined();
    } finally {
      releaseWrite();
      write.mockRestore();
    }
  });

  it("keeps the prior composition when writing preset objectives fails", async () => {
    const { activeSession } = stores;
    const { selected, sessionId } = await startWithSelectedFocus();
    const prior = activeSession.get().composition;
    failItemBind.mockReturnValueOnce(true);

    const saved = await activeSession.onPresetSelection({
      ...prior,
      id: "test-preset",
      objectives: ["objective:preset"]
    });

    expect(saved).toBe(false);
    expect(activeSession.get().composition).toEqual(prior);
    await expectSavedItems(sessionId, [selected]);
  });
});

function loadStaleItemsInMemory() {
  stores.focusItemsStore.loader({
    sessionId: "session:previous",
    items: [{ id: "objective:stale", tasks: [], blocks: [] }]
  });
}

describe("stopping focus on the running session's own list", () => {
  let finishFocus: MockInstance<typeof stores.sessionStore.finishFocus>;

  beforeEach(async () => {
    await stores.activeSession.close();
    await expectSavedItems(null, []);
    finishFocus = vi
      .spyOn(stores.sessionStore, "finishFocus")
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    finishFocus.mockRestore();
  });

  it("finishes an empty session after abandoning a focused session", async () => {
    const { activeSession, currentFocusItem } = stores;
    const { selected } = await startWithSelectedFocus();
    expect(get(currentFocusItem)?.id).toBe(selected);

    await activeSession.close();
    await expectSavedItems(null, []);
    const sessionId = await startWithObjectives();
    await activeSession.finishSession();

    expect(activeSession.get()).toMatchObject({
      currentSessionId: sessionId,
      state: SessionState.FINISHED
    });
    expect(get(currentFocusItem)).toBeUndefined();
    expectNoErrorToast();
  });

  async function startWithAlreadyRemovedFocus() {
    const { selected, sessionId } = await startWithSelectedFocus();
    const removed = await datafn.kv.merge(Resource.sessionFocusItems, {
      items: []
    });
    expect(removed.ok).toBe(true);
    await reloadSavedItems(sessionId);
    expect(get(stores.currentFocusItem)?.id).toBe(selected);
    return { selected, sessionId };
  }

  it("stops focus when the selected item has already been removed", async () => {
    const { activeSession, currentFocusItem } = stores;
    const { sessionId } = await startWithAlreadyRemovedFocus();

    expect(await activeSession.stopCurrentFocusItem()).toBe(true);
    expect(get(currentFocusItem)).toBeUndefined();
    const snapshot = await datafn.kv.get<IActiveSessionStore>(
      Resource.pointSessionSnapshotv2
    );
    expect(snapshot).toMatchObject({
      currentSessionId: sessionId,
      isQuickStartOn: false
    });
    expect(snapshot?.currentFocusItem).toBeUndefined();
    await expectSavedItems(sessionId, []);
    expectNoErrorToast();
  });

  it("clears the selection when removing an already removed focus item", async () => {
    const { activeSession, currentFocusItem } = stores;
    const { selected, sessionId } = await startWithAlreadyRemovedFocus();

    expect(await activeSession.removeFocusItem(selected)).toBe(true);
    expect(get(currentFocusItem)).toBeUndefined();
    expect(activeSession.get().currentFocusItem).toBeUndefined();
    await expectSavedItems(sessionId, []);
    expectNoErrorToast();
  });

  it("keeps a removed selection cleared when its old snapshot arrives during the save", async () => {
    const { activeSession, currentFocusItem } = stores;
    const { selected } = await startWithAlreadyRemovedFocus();
    const stale = await datafn.kv.get<IActiveSessionStore>(
      Resource.pointSessionSnapshotv2
    );
    if (!stale) throw new Error("No saved focus session");
    const session = activeSession as unknown as {
      persist(patch?: Partial<IActiveSessionStore>): ReturnType<typeof datafn.kv.merge>;
    };
    const persist = session.persist.bind(session);
    const save = vi.spyOn(session, "persist").mockImplementationOnce(async (patch) => {
      await activeSession.loader(stale);
      return persist(patch);
    });

    try {
      expect(await activeSession.removeFocusItem(selected)).toBe(true);
      expect(get(currentFocusItem)).toBeUndefined();
      expect(activeSession.get().currentFocusItem).toBeUndefined();
      expect(await datafn.kv.get<IActiveSessionStore>(Resource.pointSessionSnapshotv2))
        .toMatchObject({ currentFocusItem: undefined });
    } finally {
      save.mockRestore();
    }
  });

  it("saves each intervening focus block when two selections overlap", async () => {
    const { activeSession, currentFocusItem } = stores;
    const initial = "objective:initial";
    const first = "objective:first";
    const second = "objective:second";
    const sessionId = await startWithObjectives(initial, first, second);

    await Promise.all([
      activeSession.startTask(first),
      activeSession.startTask(second)
    ]);

    const selection = get(currentFocusItem);
    expect(selection?.id).toBe(second);
    expect(activeSession.get().currentFocusItem).toEqual(selection);
    expect(await datafn.kv.get(Resource.pointSessionSnapshotv2)).toMatchObject({
      currentSessionId: sessionId,
      currentFocusItem: selection
    });
    expect(await readSavedFocusList()).toMatchObject({
      sessionId,
      items: [
        { id: initial, blocks: [{ start: expect.any(Number), end: expect.any(Number) }] },
        { id: first, blocks: [{ start: expect.any(Number), end: expect.any(Number) }] },
        { id: second, blocks: [] }
      ]
    });
  });

  it("finishes after an earlier switch and skips a later switch", async () => {
    const { activeSession } = stores;
    const initial = "objective:initial";
    const first = "objective:first";
    const late = "objective:late";
    const sessionId = await startWithObjectives(initial, first, late);
    const before = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(before);
    try {
      const switching = activeSession.startTask(first);
      const finishing = activeSession.finishSession();
      const skipped = activeSession.startTask(late);
      now.mockReturnValue(before + 100);
      await Promise.all([switching, finishing, skipped]);
    } finally {
      now.mockRestore();
    }

    expect(finishFocus).toHaveBeenCalledExactlyOnceWith({ end: before + 100 });
    expect(activeSession.get().state).toBe(SessionState.FINISHED);
    expect(await readSavedFocusList()).toMatchObject({
      sessionId,
      items: [
        { id: initial, blocks: [{ end: before + 100 }] },
        { id: first, blocks: [{ start: before + 100, end: before + 100 }] },
        { id: late, blocks: [] }
      ]
    });
  });

  it("keeps the current selection when the queued target was removed", async () => {
    const { activeSession, currentFocusItem } = stores;
    const current = "objective:current";
    const removed = "objective:removed";
    const sessionId = await startWithObjectives(current, removed);
    const selection = get(currentFocusItem);

    await Promise.all([
      activeSession.removeFocusItem(removed),
      activeSession.startTask(removed)
    ]);

    expect(get(currentFocusItem)).toEqual(selection);
    expect(await readSavedFocusList()).toMatchObject({
      sessionId,
      items: [{ id: current, blocks: [] }],
      removedItems: [{ id: removed }]
    });
  });

  it("starts once and ignores a preset requested from the old draft", async () => {
    const { activeSession, currentFocusItem, focusItemsStore } = stores;
    const objective = "objective:staged";
    await focusItemsStore.addObjective(objective);
    const bind = vi.spyOn(focusItemsStore, "bindSession");
    let releaseWrite!: () => void;
    const pending = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const waiting = focusItemsStore.withStableItems(() => pending);
    try {
      const initialStart = activeSession.startSession();
      const repeatedStart = activeSession.startSession();
      const preset = activeSession.onPresetSelection({
        ...activeSession.get().composition,
        id: "test-other-preset",
        objectives: ["objective:unexpected"]
      });
      releaseWrite();
      await waiting;

      expect(await Promise.all([initialStart, repeatedStart, preset])).toEqual([
        true, true, false
      ]);
      expect(bind).toHaveBeenCalledTimes(1);
      expect(activeSession.get().composition.id).not.toBe("test-other-preset");
      expect(get(currentFocusItem)?.id).toBe(objective);
      await expectSavedItems(await readRunningSessionId(), [objective]);
    } finally {
      releaseWrite();
      bind.mockRestore();
    }
  });

  it("saves each overlapping Quick Focus start with its own objective", async () => {
    const { activeSession, currentFocusItem, focusItemsStore } = stores;
    const first = "objective:first";
    const second = "objective:second";
    const readSnapshot = () =>
      datafn.kv.get<IActiveSessionStore>(Resource.pointSessionSnapshotv2);
    const savedFirst: {
      snapshot?: Awaited<ReturnType<typeof readSnapshot>>;
      list?: IFocusItemsStore;
    } = {};
    finishFocus.mockImplementationOnce(async () => {
      savedFirst.snapshot = await readSnapshot();
      savedFirst.list = await readSavedFocusList();
    });

    let releaseSave!: () => void;
    const held = new Promise<void>((resolve) => { releaseSave = resolve; });
    const pending = focusItemsStore.withStableItems(() => held);
    const firstStart = activeSession.quickStart(first);
    const repeatedStart = activeSession.quickStart(first);
    const secondStart = activeSession.quickStart(second);
    releaseSave();
    await pending;

    expect(await Promise.all([firstStart, repeatedStart, secondStart])).toEqual([
      true, true, true
    ]);
    expect(finishFocus).toHaveBeenCalledTimes(1);
    expect(savedFirst.snapshot).toMatchObject({
      isSessionRunning: true,
      currentSessionId: expect.any(String),
      currentFocusItem: { id: first }
    });
    expect(savedFirst.list).toMatchObject({
      sessionId: savedFirst.snapshot?.currentSessionId,
      items: [{ id: first }]
    });
    const secondSessionId = await readRunningSessionId();
    expect(secondSessionId).not.toBe(savedFirst.snapshot?.currentSessionId);
    expect(get(currentFocusItem)?.id).toBe(second);
    expect(await readSnapshot()).toMatchObject({ currentFocusItem: { id: second } });
    await expectSavedItems(secondSessionId, [second]);
  });

  it.each([
    { first: "finish", second: "finish" },
    { first: "finish", second: "stop" },
    { first: "stop", second: "finish" }
  ] as const)(
    "finishes once without an error when $second overlaps $first",
    async ({ first, second }) => {
      const { activeSession } = stores;
      const { selected, sessionId } = await startWithSelectedFocus();
      const run = {
        finish: () => activeSession.finishSession(),
        stop: () => activeSession.stopCurrentFocusItem()
      };
      await Promise.all([run[first](), run[second]()]);

      expectNoErrorToast();
      expect(activeSession.get().state).toBe(SessionState.FINISHED);
      expect(finishFocus).toHaveBeenCalledTimes(1);
      const saved = await readSavedFocusList();
      expect(saved.sessionId).toBe(sessionId);
      expect(saved.items.find(({ id }) => id === selected)?.blocks).toHaveLength(1);
    }
  );

  it.each(["item", "task", "objective"] as const)(
    "leaves the list intact without an error when the %s is unknown",
    async (kind) => {
      const { focusItemsStore } = stores;
      const { selected, sessionId } = await startWithSelectedFocus();
      const task = "task:listed";
      await focusItemsStore.addTask(task, selected);
      await expectSavedItems(sessionId, [selected, task]);
      const before = await readSavedFocusList();

      const saved =
        kind === "item"
          ? await focusItemsStore.rearrangeFocusItems(
              "objective:unknown",
              selected
            )
          : await focusItemsStore.rearrangeTasksInObjective(
              kind === "task" ? selected : "objective:unknown",
              task,
              "task:unknown"
            );

      expectNoErrorToast();
      expect(saved).toBe(true);
      expect(await readItems()).toEqual(before);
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
  await reloadSavedItems(sessionId);
  return sessionId;
}
