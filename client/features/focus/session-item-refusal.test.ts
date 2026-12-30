import "fake-indexeddb/auto";
import { cleanup, render, waitFor } from "@testing-library/svelte";
import { get, type Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "$app/stores";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { Resource } from "@nucleum/datafn/resource.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureOverlayHost } from "@nucleum/shell/overlays/modal.store";
import { isToastRaisedAboveModal } from "@nucleum/shell/overlays/raised-toasts";
import type { IFocusItemsStore } from "./session.type";
import { SessionState } from "./sessionState.enum";

vi.setConfig({ testTimeout: 30_000 });

const HOME = vi.hoisted(() => "https://local.pointron.app/calendar");
const row = vi.hoisted(() => ({
  createTask: undefined as ((event: CustomEvent) => unknown) | undefined
}));

vi.mock("$app/stores", async () => {
  const { writable } = await import("svelte/store");
  return { page: writable({ url: new URL(HOME) }) };
});

vi.mock("./elements/focusitem/FocusItem.svelte", () => ({
  default: (_: unknown, props: { onCreateNew: typeof row.createTask }) => {
    row.createTask = props.onCreateNew;
  }
}));

vi.mock("@nucleum/shared-state/resources/record-renderer", () => ({
  requireRecordRenderer: () => () => {}
}));

const listed = "objective:test_listed";
const goal = "objective:test_goal";
const task = "task:test_task";
const newTask = expect.stringMatching(/^task:/);
const LIST = `kv:${Resource.sessionFocusItems}`;
const TIMER = `kv:${Resource.pointSessionSnapshotv2}`;
const MESSAGE = "Couldn't save the focus item change. Try again.";

type Refused = "list" | "task" | "both" | "nothing";

let stores: typeof import("./session.store");
let accountNumber = 0;
let writes: (string | string[])[] = [];

beforeEach(async () => {
  configureCommandHost({
    resolveAction: () => null,
    runAction: vi.fn(),
    runResourceAction: vi.fn()
  });
  configureOverlayHost({
    onDismiss: vi.fn(),
    openFullscreen: vi.fn(),
    closeFullscreen: vi.fn(),
    resolvePlayer: () => undefined
  });
  vi.stubGlobal("Notification", { permission: "granted" });
  stores = await import("./session.store");
  await openAccount();
  const { canSaveFocus } = await import("./preferences.store");
  await waitFor(() => expect(canSaveFocus(true)).toBe(true));
  stores.focusItemsStore.reset();
});

afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  toasts.reset();
  openUrl(HOME);
  stores.activeSession.shallowReset();
  await stores.activeSession.modify(stores.activeSession.reset(), {
    isPersist: false
  });
  stores.currentFocusItem.set(undefined);
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

function openUrl(url: string) {
  (page as unknown as Writable<{ url: URL }>).set({ url: new URL(url) });
}

function openAccount() {
  return initializeNucleumDatafn({
    product: Product.POINTRON,
    account: { dataMode: UserDataMode.LOCAL },
    dapId: `test-focus-refusal-${++accountNumber}`,
    env: "test"
  });
}

/**
 * Records the writes that reach the local storage, a list write with its items,
 * and refuses some of them there.
 */
function watchStorage(
  refused: Refused,
  { hold, error }: { hold?: Promise<void>; error?: Error } = {}
) {
  const storage = get(datafnRuntime)!.storage!;
  const { mergeRecord, upsertRecord } = storage;
  const isRefused = async (id: string) => {
    const isList = id === LIST;
    if (!isList && !id.startsWith("task:")) return;
    if (refused !== "both" && refused !== (isList ? "list" : "task")) return;
    await hold;
    throw error ?? new Error("test storage write failed");
  };
  writes = [];
  vi.spyOn(storage, "mergeRecord").mockImplementation(async function (
    this: typeof storage,
    ...write
  ) {
    const [, id, record] = write;
    const { items } = (record.value ?? {}) as Partial<IFocusItemsStore>;
    writes.push(items ? items.map((x) => x.id.toString()) : id);
    await isRefused(id);
    return mergeRecord.apply(this, write);
  });
  vi.spyOn(storage, "upsertRecord").mockImplementation(async function (
    this: typeof storage,
    ...write
  ) {
    const id = String(write[1].id);
    writes.push(id);
    await isRefused(id);
    return upsertRecord.apply(this, write);
  });
}

async function readItems() {
  const stored = await datafn.kv.get<IFocusItemsStore>(
    Resource.sessionFocusItems
  );
  return stored?.items.map((x) => x.id);
}

function shownItems() {
  return stores.focusItemsStore.get().items.map((x) => x.id);
}

/** Waits for the next second of the running timer, long after a local save. */
async function tick() {
  const { totalElapsed = 0 } = stores.activeSession.get();
  await waitFor(
    () =>
      expect(stores.activeSession.get().totalElapsed).toBeGreaterThan(
        totalElapsed
      ),
    { timeout: 3000 }
  );
}

/** Lists one goal that is saved, with a session running on it. */
async function startSession() {
  await stores.focusItemsStore.addObjective(listed);
  await stores.activeSession.startSession();
  await waitFor(async () => expect(await readItems()).toEqual([listed]));
  await tick();
}

/** Creates a task under the listed goal from its row in the Focus list. */
async function createTaskInList() {
  const { default: FocusItemList } =
    await import("./elements/focusitem/FocusItemList.svelte");
  row.createTask = undefined;
  render(FocusItemList, { props: { isInEditMode: false } });
  await waitFor(() => expect(row.createTask).toBeDefined());
  await row.createTask!(
    new CustomEvent("createNew", {
      detail: { label: "Test task", objectiveId: listed }
    })
  );
}

const additions = [
  {
    name: "a goal",
    add: () => stores.focusItemsStore.addObjective(goal),
    items: [listed, goal],
    focused: listed
  },
  {
    name: "a task",
    add: () => stores.focusItemsStore.addTask(task),
    items: [listed, task],
    focused: listed
  },
  {
    name: "a task and its goal",
    add: () => stores.focusItemsStore.addTask(task, goal),
    items: [listed, goal, task],
    focused: listed
  },
  {
    name: "a new task",
    add: () => stores.focusItemsStore.addNewTask("Test task"),
    items: [listed, newTask],
    focused: listed,
    saves: [newTask, [listed, newTask]]
  },
  {
    name: "a new task under a goal",
    add: createTaskInList,
    items: [listed, newTask],
    focused: listed,
    saves: [newTask, [listed, newTask]]
  },
  {
    name: "Focus now on a goal",
    add: () => stores.activeSession.focusObjective(goal),
    items: [listed, goal],
    focused: goal,
    saves: [[listed, goal], [listed, goal], TIMER]
  },
  {
    name: "Focus now on a task",
    add: () => stores.activeSession.focusTask(task, listed),
    items: [listed, task],
    focused: task,
    saves: [[listed, task], [listed, task], TIMER]
  }
];

/** Runs an addition over a running session and waits until it has ended. */
async function addWhileRunning(add: () => unknown, refused: Refused) {
  await startSession();
  watchStorage(refused);
  await add();
  await tick();
}

function expectMessages(count: number) {
  expect(get(toasts)).toEqual(
    Array.from({ length: count }, () =>
      expect.objectContaining({ type: AlertType.ERROR, message: MESSAGE })
    )
  );
}

function expectRunning(focused: string) {
  expect(stores.activeSession.get()).toMatchObject({
    isSessionRunning: true,
    state: SessionState.FOCUS_RUNNING
  });
  expect(get(stores.currentFocusItem)?.id).toBe(focused);
}

describe("a refused save of an added focus item", () => {
  it.each(additions)("shows one message for $name", async ({ add }) => {
    await addWhileRunning(add, "list");
    expectMessages(1);
  });

  it.each(additions)(
    "leaves list, saves and timer alone for $name",
    async ({ add, items, focused, saves = [items] }) => {
      await addWhileRunning(add, "list");

      expect(shownItems()).toEqual(items);
      expect(await readItems()).toEqual([listed]);
      expect(writes).toEqual(saves);
      expectRunning(focused);
    }
  );

  it.each(additions)("shows none for $name that is saved", async (addition) => {
    await addWhileRunning(addition.add, "nothing");
    expectMessages(0);
    expect(await readItems()).toEqual(addition.items);
  });

  it.each([true, false])(
    "raises the message over full screen Focus: %s",
    async (isFullScreen) => {
      if (isFullScreen) openUrl(`${HOME}?overlay=FULL_SCREEN_FOCUS&max=true`);
      await addWhileRunning(additions[0].add, "list");
      expectMessages(1);
      expect(get(isToastRaisedAboveModal)).toBe(isFullScreen);
    }
  );
});

describe("a refused Quick Focus", () => {
  it.each([
    { refused: "list", messages: 1 },
    { refused: "nothing", messages: 0 }
  ] as const)(
    "shows $messages messages when $refused is refused",
    async (x) => {
      watchStorage(x.refused);
      await stores.activeSession.quickStart(goal);
      await tick();
      expectMessages(x.messages);
    }
  );

  it("leaves list, saves and timer alone", async () => {
    await stores.focusItemsStore.addObjective(listed);
    await waitFor(async () => expect(await readItems()).toEqual([listed]));
    watchStorage("list");
    await stores.activeSession.quickStart(goal);
    await tick();

    expect(shownItems()).toEqual([goal]);
    expect(await readItems()).toEqual([listed]);
    expect(writes).toEqual([[goal], TIMER, TIMER]);
    expect(stores.activeSession.get().isQuickStartOn).toBe(true);
    expectRunning(goal);
  });
});

describe("a new task that cannot be created", () => {
  it.each(["task", "both"] as const)(
    "shows one message when %s is refused",
    async (refused) => {
      await addWhileRunning(createTaskInList, refused);
      expectMessages(1);
      expect(shownItems()).toEqual([listed, newTask]);
      expect(await readItems()).toEqual(
        refused === "both" ? [listed] : [listed, newTask]
      );
      expectRunning(listed);
    }
  );

  it("shows one message outside a goal", async () => {
    await addWhileRunning(
      () => stores.focusItemsStore.addNewTask("Test task"),
      "task"
    );
    expectMessages(1);
  });
});

describe("an account change before the refusal", () => {
  /** Waits until the refusal was handled. Its message would show in the same step. */
  function expectHandled(logged: { mock: { calls: unknown[][] } }) {
    return waitFor(() =>
      expect(logged.mock.calls).toContainEqual([
        expect.objectContaining({ at: "saveFocusItems" })
      ])
    );
  }

  it.each([
    { name: "a goal", refused: "list", index: 0 },
    { name: "a new task", refused: "both", index: 3 }
  ] as const)("shows no message for $name", async ({ refused, index }) => {
    const logged = vi.spyOn(logger, "error");
    let refuse!: () => void;
    await startSession();
    watchStorage(refused, {
      hold: new Promise((resolve) => (refuse = resolve))
    });
    const adding = additions[index].add();
    await waitFor(() => expect(writes).not.toEqual([]));
    await openAccount();
    refuse();
    await adding;
    await expectHandled(logged);
    expectMessages(0);
  });

  it("shows no message when another tab changed the account", async () => {
    const logged = vi.spyOn(logger, "error");
    await startSession();
    watchStorage("list", {
      error: Object.assign(new Error("test other account"), {
        code: "ACCOUNT_MISMATCH"
      })
    });
    await additions[0].add();
    await expectHandled(logged);
    expectMessages(0);
  });
});
