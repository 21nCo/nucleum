import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureOverlayHost } from "@nucleum/shell/overlays/modal.store";
import { get } from "svelte/store";
import { buildSessionCompletion } from "./session-completion";
import type { SessionComposition } from "./sessionComposition.type";
import { SessionCompositionType } from "./sessionComposition.type";
import type { IActiveSessionStore, IFocusItemsStore } from "./session.type";
import { SessionState } from "./sessionState.enum";

vi.mock("@nucleum/client/runtime/embed/embed.utils", async (original) => ({
  ...(await original<
    typeof import("@nucleum/client/runtime/embed/embed.utils")
  >()),
  postMessageToParent: vi.fn(),
  postDataToParent: vi.fn()
}));

type StartFixture = {
  durationSeconds?: number;
  startedAt: string;
  before: IActiveSessionStore;
  items: IFocusItemsStore;
  started: Record<string, unknown>;
  cleared: Record<string, unknown>;
};

/**
 * The snapshots the account service's `start_focus_session` is tested against.
 * The tool stores `started`, as the app does, and the keys in `cleared`, which
 * the app leaves out.
 */
const fixtures = Object.entries(
  JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../services/account/src/mcp/tools/start-focus-session.fixtures.json"
      ),
      "utf8"
    )
  ) as Record<string, StartFixture>
).map(([name, fixture]) => ({ name, ...fixture }));

let activeSession: typeof import("./session.store").activeSession;
let focusItemsStore: typeof import("./session.store").focusItemsStore;
let currentFocusItem: typeof import("./session.store").currentFocusItem;
let sessionStore: typeof import("./session.store").sessionStore;

function configureHosts() {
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
}

beforeAll(async () => {
  configureHosts();
  ({ activeSession, focusItemsStore, currentFocusItem, sessionStore } =
    await import("./session.store"));
}, 30_000);

beforeEach(() => {
  configureHosts();
  vi.useFakeTimers();
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.spyOn(activeSession as any, "persist").mockResolvedValue(undefined);
  currentFocusItem.set(undefined);
});

afterEach(() => {
  activeSession.shallowReset();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(fixtures)("a $name start", (fixture) => {
  it("writes the snapshot the account service is tested against", async () => {
    vi.setSystemTime(new Date(fixture.startedAt));
    const composition: SessionComposition = {
      ...fixture.before.composition,
      ...(fixture.durationSeconds && {
        type: SessionCompositionType.TOTAL_DURATION,
        totalDuration: fixture.durationSeconds
      })
    };
    await activeSession.modify(
      { ...fixture.before, notes: undefined, composition },
      { isPersist: false }
    );
    await focusItemsStore.modify(structuredClone(fixture.items), {
      isPreventCachingDefault: true
    });

    await activeSession.startSession();

    const started = activeSession.get();
    const written = JSON.stringify(started)
      .replaceAll(String(started.currentSessionId), "#session")
      .replaceAll(started.currentBlockId, "#block");
    expect(JSON.parse(written)).toEqual(fixture.started);
  });

  it("is read by the app as a running session", async () => {
    vi.setSystemTime(new Date(Date.parse(fixture.startedAt) + 60_000));
    await activeSession.modify(activeSession.reset(), { isPersist: false });

    await activeSession.loader(
      structuredClone({
        ...fixture.started,
        ...fixture.cleared
      }) as unknown as IActiveSessionStore
    );

    expect(activeSession.get()).toMatchObject({
      currentSessionId: "#session",
      isSessionRunning: true,
      start: new Date(fixture.startedAt),
      totalElapsed: 60
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });
});

describe("a start by the tool while the app still shows a finished session", () => {
  const LENGTH = 1500;
  const startedAt = Date.parse("2026-01-01T10:00:00.000Z");
  const oldItem = "objective:test-old";
  const oldNotes = { blocks: [{ id: "block:test-old-note" }] };
  const withoutItems = fixtures.find(({ name }) => name === "withoutItems")!;
  let saved: ReturnType<typeof buildSessionCompletion>[];

  const oldSnapshot = (ended: Partial<IActiveSessionStore> = {}) =>
    ({
      ...withoutItems.before,
      currentSessionId: "session:test-old",
      type: "COUNTDOWN",
      state: SessionState.FOCUS_RUNNING,
      isSessionRunning: true,
      plannedDuration: LENGTH,
      start: new Date(startedAt - 2 * LENGTH * 1000),
      end: new Date(startedAt - LENGTH * 1000),
      currentFocusItem: {
        id: oldItem,
        start: startedAt - 2 * LENGTH * 1000 + 1
      },
      timeRemainingToTakeBreak: 1800,
      intervals: [
        {
          id: "block:test-old",
          type: 1,
          start: startedAt - 2 * LENGTH * 1000,
          duration: LENGTH,
          progress: 0
        }
      ],
      currentBlockId: "block:test-old",
      notes: oldNotes,
      ...ended
    }) as unknown as IActiveSessionStore;

  const oldItems = () =>
    ({
      items: [{ id: oldItem, tasks: [], blocks: [] }],
      removedItems: []
    }) as IFocusItemsStore;

  /** Runs the old countdown for its last ten minutes and finishes it here or on another device. */
  async function finishOldSession(isOnThisDevice: boolean) {
    vi.setSystemTime(startedAt - LENGTH * 1000 - 600_000);
    focusItemsStore.loader(oldItems());
    await activeSession.modify(activeSession.reset(), { isPersist: false });
    await activeSession.loader(oldSnapshot());
    await vi.advanceTimersByTimeAsync(590_000);
    if (isOnThisDevice) await activeSession.finishSession();
    else
      await activeSession.loader(
        oldSnapshot({
          state: SessionState.FINISHED,
          isSessionRunning: false,
          totalElapsed: LENGTH - 10,
          timeElapsed: LENGTH - 10
        })
      );
    expect(activeSession.get()).toMatchObject({
      state: SessionState.FINISHED,
      notes: oldNotes
    });
    saved.length = 0;
  }

  async function loadToolStart() {
    vi.setSystemTime(startedAt);
    focusItemsStore.loader(structuredClone(withoutItems.items));
    await activeSession.loader(
      structuredClone({
        ...withoutItems.started,
        ...withoutItems.cleared
      }) as unknown as IActiveSessionStore
    );
  }

  beforeEach(() => {
    saved = [];
    vi.spyOn(focusItemsStore, "modify").mockImplementation(async (next) => {
      focusItemsStore.loader({ ...focusItemsStore.get(), ...next });
      return undefined;
    });
    vi.spyOn(sessionStore, "finishFocus").mockImplementation(async (params) => {
      saved.push(
        buildSessionCompletion(
          activeSession.get(),
          focusItemsStore.get(),
          params
        )
      );
    });
  });

  describe.each([
    { device: "this device", isOnThisDevice: true },
    { device: "another device", isOnThisDevice: false }
  ])("finished on $device", ({ isOnThisDevice }) => {
    beforeEach(async () => {
      await finishOldSession(isOnThisDevice);
      await loadToolStart();
    });

    it("keeps nothing of it in the running session", async () => {
      await vi.advanceTimersByTimeAsync(2000);
      expect(activeSession.get()).toMatchObject({
        currentSessionId: "#session",
        totalElapsed: 2,
        timeElapsed: 2,
        timeRemainingToTakeBreak: 1799,
        notes: { blocks: [] },
        end: null
      });
      expect(get(currentFocusItem)?.id ?? "").toBe("");
    });

    it("counts from its own start past the old end and saves only its own record", async () => {
      const elapsed = 2 * LENGTH;
      await vi.advanceTimersByTimeAsync(elapsed * 1000);
      expect(activeSession.get()).toMatchObject({
        isSessionRunning: true,
        state: SessionState.FOCUS_RUNNING,
        totalElapsed: elapsed,
        timeElapsed: elapsed
      });

      await activeSession.finishSession();

      expect(saved).toHaveLength(1);
      const [{ session, logs, allItems }] = saved;
      expect(session).toMatchObject({
        id: "#session",
        type: "COUNTUP",
        elapsed,
        startUnix: startedAt,
        endUnix: startedAt + elapsed * 1000,
        notes: { blocks: [] }
      });
      expect(session.plannedEndUnix).toBeUndefined();
      expect(allItems).toEqual([]);
      expect(logs).toEqual([
        expect.objectContaining({
          sessionId: "#session",
          focus: elapsed,
          startUnix: startedAt,
          endUnix: startedAt + elapsed * 1000
        })
      ]);
    });

    it("counts an item added again only from when it is started", async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      await focusItemsStore.addObjective(oldItem);
      await activeSession.startTask(oldItem);
      await vi.advanceTimersByTimeAsync(60_000);
      await activeSession.finishSession();

      expect(focusItemsStore.get().items).toMatchObject([
        {
          id: oldItem,
          blocks: [{ start: startedAt + 60_000, end: startedAt + 120_000 }]
        }
      ]);
    });
  });
});
