import "fake-indexeddb/auto";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn,
  updateNucleumDatafnConnectivity
} from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { appEvents } from "@nucleum/shared-state/events/app-events.store";
import { PointronEvent } from "@nucleum/shared-state/events/focus-event.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import { connectDatafnRemote } from "../../../tests/fixtures/datafn-remote";
import { startMemorySyncServer } from "../../../services/account/src/testing/memory-sync-server";
import { ObjectiveStatus, ObjectiveType } from "./goals/goal.type";
import { canSaveFocus } from "./preferences.store";
import { activeSession, currentFocusItem, focusItemsStore } from "./session.store";
import { BlockType } from "./session.type";
import { SessionState } from "./sessionState.enum";

const cleanups: Array<() => void | Promise<void>> = [];
const runAction = vi.fn();
const seed = structuredClone(activeSession.get());

/** Holds one stage of a Focus save or read until the test releases it. */
function hold() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  cleanups.unshift(release);
  return { promise, release };
}

type Write = {
  resource: string;
  operation: string;
  id: string;
  record?: Record<string, unknown>;
  relations?: { items: { $ref: string }[] };
};

/** Records saves at the receiving account, with an optional pause on one write. */
function recordWrites(onWrite?: (write: Write) => void | Promise<void>) {
  const writes: Write[] = [];
  return {
    writes,
    async observe(request: Request) {
      if (!request.url.endsWith("/mutation")) return;
      const body = await request.clone().json();
      const batch: Write[] = Array.isArray(body) ? body : [body];
      writes.push(...batch);
      if (onWrite) for (const write of batch) await onWrite(write);
    }
  };
}

/** Seeds independently saved Focus state in the connected account. */
async function saveRunningFocus(label: string) {
  const start = Date.now() - 30_000;
  const id = `objective:${label}`;
  const currentSessionId = `session:${label}`;
  assertDatafnMutationSucceeded(await datafn.objective.mutate({
    id,
    operation: "insert",
    record: { id, label, status: ObjectiveStatus.NOT_STARTED, type: ObjectiveType.INDEFINITE }
  }));
  assertDatafnMutationSucceeded(await datafn.kv.set(Resource.sessionFocusItems, {
    items: [{ id, blocks: [{ start, end: start + 5000 }] }],
    removedItems: []
  }));
  assertDatafnMutationSucceeded(await datafn.kv.set(Resource.pointSessionSnapshotv2, {
    ...seed,
    currentSessionId,
    start,
    intervals: [{ id: "focus-block", start, type: BlockType.FOCUS, progress: 0, duration: 0 }],
    currentBlockId: "focus-block",
    isSessionRunning: true,
    state: SessionState.FOCUS_RUNNING,
    isQuickStartOn: true,
    currentFocusItem: { id, start: start + 6000 }
  }));
  await expectRunningFocus(currentSessionId, id);
  return { id, currentSessionId };
}

async function expectRunningFocus(sessionId: string, itemId: string) {
  await vi.waitFor(() => {
    expect(canSaveFocus(true)).toBe(true);
    expect(activeSession.get()).toMatchObject({
      currentSessionId: sessionId,
      isSessionRunning: true,
      state: SessionState.FOCUS_RUNNING
    });
    expect(get(currentFocusItem)?.id).toBe(itemId);
    expect(focusItemsStore.get().items).toMatchObject([{ id: itemId }]);
  });
}

beforeEach(() => {
  configureCommandHost({
    resolveAction: () => null,
    runAction,
    runResourceAction: () => undefined
  });
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.spyOn(appEvents, "publish");
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  activeSession.clearIntervals();
  window.localStorage.removeItem("uiState");
  toasts.reset();
  runAction.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])("saves Focus in the signed-in session after its first reads (close: %s)", async (isClose) => {
  const userId = `test-focus-returning-${isClose}`;
  const server = await startMemorySyncServer(`user:${userId}`);
  cleanups.push(async () => {
    await destroyNucleumDatafn();
    await datafn.switchContext({ namespace: "test-focus-cleanup", sync: { mode: "local-only" } });
    await server.close();
  });
  const snapshotRead = hold();
  const requested = vi.fn();
  const saves = recordWrites();
  let holdSnapshot = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (holdSnapshot && request.url.endsWith("/query")) {
      const { filters } = await request.clone().json();
      if ([filters?.id, filters?.id?.eq].includes(`kv:${Resource.pointSessionSnapshotv2}`)) {
        requested();
        await snapshotRead.promise;
      }
    }
    await saves.observe(request);
    return server.router.handle(request);
  });
  const initialize = () => initializeNucleumDatafn({
    product: Product.POINTRON,
    account: { userId, dataMode: UserDataMode.CLOUD },
    dapId: "test-focus-device",
    env: "test",
    isOfflinabilityEnabled: false
  });
  const previous = await initialize();
  const priorFocus = await saveRunningFocus("test-focus-earlier");
  const oldTimer = activeSession.timer;
  expect(await updateNucleumDatafnConnectivity(true)).toBe(previous);
  expect(await updateNucleumDatafnConnectivity(false)).toBe(previous);

  const clearTimer = vi.spyOn(globalThis, "clearInterval");
  await destroyNucleumDatafn();
  expect(get(datafnRuntime)).toBeNull();
  holdSnapshot = true;
  const current = await initialize();
  expect(current).not.toBe(previous);
  expect(current.namespace).toBe(previous.namespace);
  await vi.waitFor(() => expect(requested).toHaveBeenCalled());

  const deviceBefore = window.localStorage.getItem("uiState");
  saves.writes.length = 0;
  await activeSession.finishSession();
  await activeSession.close();
  expect(saves.writes).toEqual([]);
  expect(window.localStorage.getItem("uiState")).toBe(deviceBefore);
  expect(clearTimer).toHaveBeenCalledWith(oldTimer);
  expect(activeSession.get().isSessionRunning).toBe(false);

  holdSnapshot = false;
  snapshotRead.release();
  await expectRunningFocus(priorFocus.currentSessionId, priorFocus.id);
  await activeSession.startSession();
  const { currentSessionId } = activeSession.get();
  expect(currentSessionId).toBeDefined();
  expect(currentSessionId).not.toBe(priorFocus.currentSessionId);
  await activeSession.finishSession({ isClose });
  await datafn.flushAll();
  const result = await datafn.session.query({ filters: { id: currentSessionId! }, select: ["*", "items.*"] });
  expect(result.data).toMatchObject([{ id: currentSessionId, items: [{ id: priorFocus.id }] }]);
  expect((await datafn.sessionLog.query({ filters: { sessionId: currentSessionId! } })).data).toEqual(
    expect.arrayContaining([expect.objectContaining({ objectiveId: priorFocus.id })])
  );
  await vi.waitFor(() => expect(uiState.getState(UIState.recentFocusItems)).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: priorFocus.id })])
  ));
  const snapshot = await datafn.kv.get(Resource.pointSessionSnapshotv2);
  expect(snapshot).toMatchObject({
    isSessionRunning: false,
    state: isClose ? SessionState.NOT_STARTED : SessionState.FINISHED
  });
  expect(uiState.getState(UIState.closedFocusSessionId, {
    scope: UIStateScope.DAP,
    subVariables: [current.namespace]
  })).toBe(isClose ? currentSessionId : undefined);
});

it.each([false, true])("keeps a Focus save in the account session that started it (close: %s)", async (isClose) => {
  const response = hold();
  const relation = vi.fn();
  const sending = recordWrites(async (write) => {
    if (write.resource === Resource.session && write.operation === "relate") {
      relation();
      await response.promise;
    }
  });
  const receiving = recordWrites();
  cleanups.push(await connectDatafnRemote(`user:test-focus-sending-${isClose}`, sending.observe));
  const source = await saveRunningFocus("test-focus-sending");
  const finishing = activeSession.finishSession({ isClose });
  cleanups.push(async () => { await finishing; });
  await vi.waitFor(() => expect(relation).toHaveBeenCalled());

  cleanups.push(await connectDatafnRemote(`user:test-focus-receiving-${isClose}`, receiving.observe));
  const target = await saveRunningFocus("test-focus-receiving");
  const timer = activeSession.timer;
  const clearTimer = vi.spyOn(globalThis, "clearInterval");
  const items = structuredClone(focusItemsStore.get());
  const snapshot = await datafn.kv.get(Resource.pointSessionSnapshotv2);
  const device = window.localStorage.getItem("uiState");
  receiving.writes.length = 0;
  vi.mocked(appEvents.publish).mockClear();
  runAction.mockClear();
  response.release();
  await finishing;
  await datafn.flushAll();

  expect(sending.writes).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: source.currentSessionId, operation: "insert" }),
    expect.objectContaining({
      id: source.currentSessionId,
      operation: "relate",
      relations: { items: [expect.objectContaining({ $ref: source.id })] }
    })
  ]));
  expect(receiving.writes).toEqual([]);
  expect(await datafn.kv.get(Resource.pointSessionSnapshotv2)).toEqual(snapshot);
  expect(window.localStorage.getItem("uiState")).toBe(device);
  expect(uiState.getState(UIState.closedFocusSessionId, {
    scope: UIStateScope.DAP,
    subVariables: [datafn.currentNamespace()!]
  })).toBeUndefined();
  expect(focusItemsStore.get()).toEqual(items);
  expect(activeSession.timer).toBe(timer);
  expect(clearTimer).not.toHaveBeenCalledWith(timer);
  await expectRunningFocus(target.currentSessionId, target.id);
  expect(appEvents.publish).not.toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
  expect(appEvents.publish).not.toHaveBeenCalledWith(PointronEvent.SESSION_CLOSED);
  expect(runAction).not.toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
});

it("waits for a running Finish within its own account session before starting Quick Focus", async () => {
  const response = hold();
  const held = vi.fn();
  const saves = recordWrites(async ({ resource, operation }) => {
    if (resource === Resource.session && operation === "relate") {
      held();
      await response.promise;
    }
  });
  cleanups.push(await connectDatafnRemote("user:test-focus-quick-first", saves.observe));
  await saveRunningFocus("test-focus-quick-first");
  const finishing = activeSession.finishSession();
  const sourceQuick = activeSession.quickStart("objective:test-focus-quick-first");
  cleanups.push(async () => { await Promise.allSettled([finishing, sourceQuick]); });
  await vi.waitFor(() => expect(held).toHaveBeenCalled());
  expect(get(currentFocusItem)).toBeUndefined();
  expect(activeSession.get().currentSessionId).toBe("session:test-focus-quick-first");

  cleanups.push(await connectDatafnRemote("user:test-focus-quick-second"));
  await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
  const targetQuick = activeSession.quickStart("objective:test-focus-quick-second");
  cleanups.push(async () => { await targetQuick; });
  await vi.waitFor(() => {
    expect(activeSession.get().isSessionRunning).toBe(true);
    expect(get(currentFocusItem)?.id).toBe("objective:test-focus-quick-second");
  });
  response.release();
  await Promise.all([targetQuick, sourceQuick, finishing]);
  expect(get(currentFocusItem)?.id).toBe("objective:test-focus-quick-second");
});
