import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import type { SessionComposition } from "./sessionComposition.type";
import { SessionCompositionType } from "./sessionComposition.type";
import type { IActiveSessionStore, IFocusItemsStore } from "./session.type";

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
};

/** The snapshots the account service's `start_focus_session` is tested against. */
const fixtures = Object.entries(
  JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        "services/account/src/mcp/tools/start-focus-session.fixtures.json"
      ),
      "utf8"
    )
  ) as Record<string, StartFixture>
).map(([name, fixture]) => ({ name, ...fixture }));

let activeSession: typeof import("./session.store").activeSession;
let focusItemsStore: typeof import("./session.store").focusItemsStore;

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
  ({ activeSession, focusItemsStore } = await import("./session.store"));
}, 30_000);

beforeEach(() => {
  configureHosts();
  vi.useFakeTimers();
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.spyOn(activeSession as any, "persist").mockResolvedValue(undefined);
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
      structuredClone(fixture.started) as unknown as IActiveSessionStore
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
