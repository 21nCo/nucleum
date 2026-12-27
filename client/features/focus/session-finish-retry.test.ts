import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { startMemorySyncServer } from "../../../services/account/src/testing/memory-sync-server";
import { createReactiveNotes } from "../../../tests/fixtures/focus-notes.svelte";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureOverlayHost } from "@nucleum/shell/overlays/modal.store";
import { ObjectiveStatus, ObjectiveType } from "./goals/goal.type";
import { SessionType } from "./logs/log.type";
import type { SessionRelatedItem } from "./logs/session-items.utils";
import {
  BlockType,
  type IActiveSessionStore,
  type IFocusItemsStore
} from "./session.type";
import { SessionState } from "./sessionState.enum";

type LogMutate = typeof datafn.sessionLog.mutate;

const intercept = vi.hoisted(() => ({
  logs: undefined as LogMutate | undefined
}));

vi.mock("@nucleum/datafn/datafn.store", async (load) => {
  const module = await load<typeof import("@nucleum/datafn/datafn.store")>();
  return {
    ...module,
    datafn: new Proxy(module.datafn, {
      get(target, key, receiver) {
        const resource = Reflect.get(target, key, receiver);
        if (key !== "sessionLog" || !intercept.logs) return resource;
        return new Proxy(resource as object, {
          get: (target, method) =>
            method === "mutate" ? intercept.logs : Reflect.get(target, method)
        });
      }
    })
  };
});

vi.mock("@nucleum/client/runtime/embed/embed.utils", async (load) => ({
  ...(await load<typeof import("@nucleum/client/runtime/embed/embed.utils")>()),
  postMessageToParent: vi.fn(),
  postDataToParent: vi.fn()
}));

const original = "objective:original";
const selected = "objective:selected";
const replacement = "objective:replacement";
const sessionId = "session:retry";
const start = Date.now() - 60_000;
const end = start + 40_000;

let store: typeof import("./session.store");
let inactive: IActiveSessionStore;
let loadSession: typeof store.activeSession.loader;
let loadItems: typeof store.focusItemsStore.loader;

const runAction = vi.fn();
let server: Awaited<ReturnType<typeof startMemorySyncServer>> | undefined;

beforeAll(async () => {
  configureCommandHost({
    resolveAction: () => null,
    runAction,
    runResourceAction: vi.fn()
  });
  configureOverlayHost({
    onDismiss: vi.fn(),
    openFullscreen: vi.fn(),
    closeFullscreen: vi.fn(),
    resolvePlayer: () => undefined
  });
  store = await import("./session.store");
  inactive = store.activeSession.get();
  loadSession = store.activeSession.loader.bind(store.activeSession);
  loadItems = store.focusItemsStore.loader.bind(store.focusItemsStore);
}, 30_000);

beforeEach(async () => {
  vi.spyOn(store.activeSession, "loader").mockResolvedValue(undefined);
  vi.spyOn(store.focusItemsStore, "loader").mockReturnValue(undefined);
  vi.spyOn(store.focusItemsStore, "refreshRecents").mockResolvedValue(
    undefined
  );
  vi.stubGlobal("Notification", { permission: "granted" });
  await initializeNucleumDatafn({
    env: `test-${crypto.randomUUID()}`,
    product: Product.POINTRON,
    account: { dataMode: UserDataMode.LOCAL, userId: "focus-done-test" },
    dapId: "focus-done-device"
  });
  await addObjectives();
});

async function addObjectives() {
  const result = await datafn.objective.mutate(
    [original, selected, replacement].map((id) => ({
      id,
      operation: "insert",
      record: {
        id,
        label: id,
        status: ObjectiveStatus.NOT_STARTED,
        type: ObjectiveType.INDEFINITE
      }
    }))
  );
  assertDatafnMutationSucceeded(result);
}

/** Moves to a signed-in user who writes straight to the account service. */
async function connectDirectly() {
  const userId = "user:focus-done-test";
  const service = await startMemorySyncServer(userId);
  server = service;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const url = `http://localhost${pathname.replace(/^.*\/datafn/, "/datafn")}`;
    return service.router.handle(
      new Request(url, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body
      })
    );
  });
  const runtime = await initializeNucleumDatafn({
    env: "test",
    product: Product.POINTRON,
    account: { dataMode: UserDataMode.CLOUD, userId },
    dapId: "focus-done-device",
    isOfflinabilityEnabled: false
  });
  expect(runtime.mode).toBe("sync-direct");
  await addObjectives();
}

afterEach(async () => {
  intercept.logs = undefined;
  store.activeSession.shallowReset();
  store.currentFocusItem.set(undefined);
  await destroyNucleumDatafn();
  await server?.close();
  server = undefined;
  window.localStorage.removeItem("uiState");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const itemsWithSelection = () => ({
  items: [
    { id: original, blocks: [{ start, end: start + 10_000 }] },
    { id: selected, blocks: [] }
  ],
  removedItems: []
});
const selection = { id: selected, start: start + 10_000 };

async function prepareCountdown(params?: {
  items?: IFocusItemsStore;
  selection?: IActiveSessionStore["currentFocusItem"];
}) {
  await store.focusItemsStore.modify(
    params?.items ?? { items: [], removedItems: [] }
  );
  store.currentFocusItem.set(params?.selection);
  await store.activeSession.modify({
    ...inactive,
    currentSessionId: sessionId,
    currentFocusItem: params?.selection,
    type: SessionType.COUNTDOWN,
    state: SessionState.FOCUS_RUNNING,
    isSessionRunning: true,
    start: new Date(start),
    end: new Date(end),
    plannedDuration: 40,
    currentBlockId: "focus",
    intervals: [
      {
        id: "focus",
        type: BlockType.FOCUS,
        start: start - 1,
        duration: 40,
        progress: 0
      }
    ]
  });
}

const readSnapshot = async () =>
  (await datafn.kv.get(Resource.pointSessionSnapshotv2)) as IActiveSessionStore;

const readItems = async () =>
  (await datafn.kv.get(Resource.sessionFocusItems)) as IFocusItemsStore;

async function waitForRunOut() {
  await vi.waitFor(async () =>
    expect((await readSnapshot()).state).toBe(SessionState.PRE_FINISHED)
  );
}

async function waitForClose() {
  await vi.waitFor(async () =>
    expect((await readSnapshot()).state).toBe(SessionState.NOT_STARTED)
  );
}

async function runOut(params?: Parameters<typeof prepareCountdown>[0]) {
  await prepareCountdown(params);
  store.activeSession.prefinishSession();
  await waitForRunOut();
}

/** Restores the stored state as a new page does, without the cut-off finish. */
async function reload() {
  intercept.logs = undefined;
  Object.assign(store.activeSession, { finishing: undefined });
  store.activeSession.shallowReset();
  store.currentFocusItem.set(undefined);
  await store.activeSession.modify(
    { ...inactive, pendingCompletion: null },
    { isPersist: false }
  );
  loadItems(await readItems());
  await loadSession(await readSnapshot());
}

function done() {
  return store.activeSession.finishSession({ isClose: true });
}

/** Holds the final write after committing the requested prefix through local DataFn. */
function holdLogWrite(logCount: number) {
  const write = datafn.sessionLog.mutate;
  let markHeld!: (logIds: string[]) => void;
  let release!: () => void;
  const held = new Promise<string[]>((resolve) => {
    markHeld = resolve;
  });
  const proceed = new Promise<void>((resolve) => {
    release = resolve;
  });

  intercept.logs = async (mutations) => {
    const records = Array.isArray(mutations) ? mutations : [mutations];
    if (logCount > 0) {
      assertDatafnMutationSucceeded(await write(records.slice(0, logCount)));
    }
    markHeld(records.map(({ id }) => String(id)).sort());
    await proceed;
    return write(records);
  };

  return { held, release };
}

async function savedSession() {
  const result = await datafn.session.query({
    filters: { id: sessionId },
    select: ["*", "items.*#"]
  });
  expect(result.data).toHaveLength(1);
  const session = result.data![0];
  return {
    ...session,
    items: session.items as SessionRelatedItem[] | undefined
  };
}

async function savedLogs() {
  const result = await datafn.sessionLog.query({ filters: { sessionId } });
  return (result.data ?? []).sort((a, b) => a.startUnix - b.startUnix);
}

async function expectOriginalLogs() {
  expect(await savedLogs()).toMatchObject([
    { objectiveId: original, focus: 10, breakTime: 0 },
    { objectiveId: selected, focus: 30, breakTime: 0 }
  ]);
}

async function expectQuickFocusOnSelected() {
  expect(store.activeSession.get()).toMatchObject({
    state: SessionState.FOCUS_RUNNING,
    isQuickStartOn: true
  });
  expect(store.activeSession.get().currentSessionId).not.toBe(sessionId);
  expect((await readItems()).items.map(({ id }) => id)).toEqual([selected]);
}

it.each([
  { interruption: "after the session write", logCount: 0, isDirect: false },
  { interruption: "after the first log write", logCount: 1, isDirect: false },
  {
    interruption: "after the direct session write",
    logCount: 0,
    isDirect: true
  },
  {
    interruption: "after the direct first log write",
    logCount: 1,
    isDirect: true
  }
])(
  "replays the identical result $interruption",
  async ({ logCount, isDirect }) => {
    if (isDirect) await connectDirectly();
    await runOut({ items: itemsWithSelection(), selection });
    const { held } = holdLogWrite(logCount);
    void done();
    const firstLogIds = await held;
    const firstSession = await savedSession();
    expect(await savedLogs()).toHaveLength(logCount);

    await reload();
    await done();

    expect(await savedSession()).toMatchObject({
      blocks: firstSession.blocks,
      items: firstSession.items,
      startUnix: firstSession.startUnix,
      endUnix: firstSession.endUnix,
      elapsed: firstSession.elapsed
    });
    await expectOriginalLogs();
    expect((await savedLogs()).map(({ id }) => id).sort()).toEqual(firstLogIds);
    await waitForClose();
    expect((await readSnapshot()).pendingCompletion).toBeNull();
  }
);

it("keeps an older stored result without write ids as it was", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held } = holdLogWrite(0);
  void done();
  const firstLogIds = await held;
  const { pendingCompletion } = await readSnapshot();
  const { mutationIds, ...older } = pendingCompletion!;
  expect(mutationIds?.logs).toHaveLength(firstLogIds.length);

  await reload();
  await store.activeSession.modify(
    { pendingCompletion: older },
    { isPersist: false }
  );
  await done();

  await expectOriginalLogs();
  expect((await savedLogs()).map(({ id }) => id).sort()).toEqual(firstLogIds);
});

it("replays the original items when replacement items load before the new timer", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held } = holdLogWrite(0);
  void done();
  const originalIds = await held;
  await datafn.kv.merge(Resource.sessionFocusItems, {
    items: [{ id: replacement, blocks: [] }],
    removedItems: []
  });

  await reload();
  expect(store.focusItemsStore.get().items.map(({ id }) => id)).toEqual([
    replacement
  ]);
  expect(store.activeSession.get().currentSessionId).toBe(sessionId);
  await done();

  await expectOriginalLogs();
  expect((await savedLogs()).map(({ id }) => id).sort()).toEqual(originalIds);
  expect((await savedSession()).items?.map(({ id }) => id).sort()).toEqual([
    original,
    selected
  ]);
});

it("keeps dev behavior when a legacy interrupted snapshot has no saved result", async () => {
  await runOut({ items: itemsWithSelection() });
  const { held } = holdLogWrite(0);
  void store.sessionStore.finishFocus({ end });
  await held;
  await datafn.kv.merge(Resource.sessionFocusItems, {
    items: [{ id: replacement, blocks: [{ start, end }] }],
    removedItems: []
  });

  await reload();
  await done();

  expect(await savedLogs()).toMatchObject([
    { objectiveId: replacement, focus: 40 }
  ]);
});

it("keeps the same objective when Quick Focus starts during Done", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held, release } = holdLogWrite(0);
  const finishing = done();
  await held;
  const reset = vi.spyOn(store.focusItemsStore, "reset");
  const starting = store.activeSession.quickStart(selected);
  const resetWhileSaving = reset.mock.calls.length;
  release();
  await Promise.all([finishing, starting]);
  expect(resetWhileSaving).toBe(0);
  await expectQuickFocusOnSelected();
  await expectOriginalLogs();
});

it("starts Quick Focus after a Done whose save failed", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  let fail!: (error: Error) => void;
  const save = vi.spyOn(store.sessionStore, "finishFocus").mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    })
  );
  const finishing = done();
  const starting = store.activeSession.quickStart(selected);
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  fail(new Error("test failure"));

  await Promise.all([finishing, starting]);
  await expectQuickFocusOnSelected();
});

it("starts Quick Focus after both saves when Done is pressed twice", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held, release } = holdLogWrite(0);
  const first = done();
  await held;
  await loadSession(await readSnapshot());
  vi.spyOn(store.sessionStore, "finishFocus").mockResolvedValueOnce(undefined);
  const second = done();
  const starting = store.activeSession.quickStart(selected);
  await second;
  release();

  await Promise.all([first, starting]);
  await expectQuickFocusOnSelected();
  await expectOriginalLogs();
});

it("starts Quick Focus after a Done pressed while it was waiting", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held, release } = holdLogWrite(0);
  const first = done();
  await held;
  await loadSession(await readSnapshot());
  const starting = store.activeSession.quickStart(selected);
  let endSecond!: () => void;
  vi.spyOn(store.sessionStore, "finishFocus").mockReturnValueOnce(
    new Promise((resolve) => {
      endSecond = resolve;
    })
  );
  const second = done();
  release();
  await first;
  endSecond();

  await Promise.all([second, starting]);
  await expectQuickFocusOnSelected();
  await expectOriginalLogs();
});

it("saves one set of logs when Done is pressed again during the save", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held, release } = holdLogWrite(0);
  const first = done();
  await held;
  await loadSession(await readSnapshot());
  const second = done();
  release();

  await Promise.all([first, second]);

  await expectOriginalLogs();
});

it("saves the session when its result cannot be stored first", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const persistence = store.activeSession as unknown as {
    persist(): Promise<{ ok: boolean }>;
  };
  vi.spyOn(persistence, "persist").mockResolvedValueOnce({ ok: false });

  await done();

  expect(get(store.currentFocusItem)).toBeUndefined();
  await expectOriginalLogs();
});

it("keeps the finished session loaded while its result is being stored", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const loader = vi
    .mocked(store.activeSession.loader)
    .mockImplementation(loadSession);
  loader.mockClear();
  const states: SessionState[] = [];
  const unsubscribe = store.activeSession.subscribe(({ state }) =>
    states.push(state)
  );
  const { held, release } = holdLogWrite(0);
  const finishing = done();
  await held;
  await vi.waitFor(() => expect(loader).toHaveBeenCalled());
  unsubscribe();
  release();
  await finishing;

  expect(states).toContain(SessionState.PRE_FINISHED);
  expect(states).not.toContain(SessionState.NOT_STARTED);
  await expectOriginalLogs();
});

it("forgets the stored result when another window closed the session", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const { held } = holdLogWrite(0);
  void done();
  await held;
  await reload();
  expect(store.activeSession.get().pendingCompletion).toBeTruthy();

  await loadSession({ ...inactive, pendingCompletion: null });

  expect(store.activeSession.get().pendingCompletion).toBeFalsy();
});

it("uses the eventual run-out after an interrupted manual Finish resumes", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(start + 20_000);
  await prepareCountdown();
  const { held } = holdLogWrite(0);
  void store.activeSession.finishSession();
  await held;
  expect(await savedSession()).toMatchObject({
    endUnix: start + 20_000,
    elapsed: 20
  });

  await reload();
  expect(store.activeSession.get().state).toBe(SessionState.FOCUS_RUNNING);
  vi.advanceTimersByTime(20_000);
  await waitForRunOut();
  await reload();
  await done();

  expect(await savedSession()).toMatchObject({ endUnix: end, elapsed: 40 });
  expect(await savedLogs()).toMatchObject([{ focus: 40 }]);
});

it("saves notes from a Svelte state proxy", async () => {
  await runOut({ items: itemsWithSelection(), selection });
  const notes = {
    blocks: [
      {
        id: "focus-note",
        contentType: NodeType.SIMPLE_TEXT as const,
        body: "Test notes"
      }
    ]
  };
  const reactiveNotes = createReactiveNotes(notes);
  expect(reactiveNotes).not.toBe(notes);
  await store.activeSession.modify(
    { notes: reactiveNotes },
    { isPersist: false }
  );

  await done();

  expect(get(store.currentFocusItem)).toBeUndefined();
  expect(await savedSession()).toMatchObject({ notes });
  await expectOriginalLogs();
});

it("preserves a newly added objective that was never started", async () => {
  await prepareCountdown();
  await store.focusItemsStore.addObjective(original);
  store.activeSession.prefinishSession();
  await waitForRunOut();

  await done();

  expect((await savedSession()).items?.map(({ id }) => id)).toEqual([original]);
});

it.each([
  { name: "contains only unstarted items", blocks: [] },
  {
    name: "contains a block starting after its cutoff",
    blocks: [{ start: end + 1_000, end: end + 4_000 }]
  }
])("preserves the run-out list when it $name", async ({ blocks }) => {
  await runOut({
    items: {
      items: [
        { id: original, blocks },
        { id: selected, blocks: [] }
      ],
      removedItems: []
    }
  });

  await done();

  expect((await savedSession()).items?.map(({ id }) => id).sort()).toEqual([
    original,
    selected
  ]);
  const logs = await savedLogs();
  if (blocks.length) {
    expect(logs).toContainEqual(
      expect.objectContaining({
        objectiveId: original,
        startUnix: blocks[0].start,
        endUnix: blocks[0].end
      })
    );
  }
});
