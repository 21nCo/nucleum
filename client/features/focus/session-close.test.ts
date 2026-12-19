import "fake-indexeddb/auto";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
let activeSession: typeof import("./session.store").activeSession;
import { SessionState } from "./sessionState.enum";
import { PointronEvent } from "@nucleum/shared-state/events/focus-event.enum";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import {
  UIState,
  UIStateScope
} from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import type { IActiveSessionStore } from "./session.type";
import { configureSessionTestHosts } from "./session-hosts.test.setup";

const datafnOverrides = vi.hoisted(
  () => ({}) as Record<string | symbol, unknown>
);

vi.mock("@nucleum/datafn/datafn.store", async (original) => {
  const actual =
    await original<typeof import("@nucleum/datafn/datafn.store")>();
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) =>
        key in datafnOverrides ? datafnOverrides[key] : Reflect.get(target, key)
    })
  };
});

vi.mock("@nucleum/client/runtime/embed/embed.utils", async (original) => ({
  ...(await original<
    typeof import("@nucleum/client/runtime/embed/embed.utils")
  >()),
  postMessageToParent: vi.fn(),
  postDataToParent: vi.fn()
}));

let runAction: ReturnType<typeof configureSessionTestHosts>;

function finishedSnapshot(
  sessionId: string,
  state: SessionState = SessionState.FINISHED
): IActiveSessionStore {
  return {
    ...activeSession.get(),
    currentSessionId: sessionId,
    state,
    isSessionRunning: false
  };
}

function readClosedSessionId() {
  return uiState.getState(UIState.closedFocusSessionId, {
    scope: UIStateScope.DAP
  });
}

beforeAll(async () => {
  runAction = configureSessionTestHosts();
  activeSession = (await import("./session.store")).activeSession;
}, 30_000);

beforeEach(() => {
  runAction = configureSessionTestHosts();
  window.localStorage.removeItem("uiState");
  vi.spyOn(activeSession as any, "persist").mockResolvedValue(undefined);
});

afterEach(() => {
  for (const key of Reflect.ownKeys(datafnOverrides))
    delete datafnOverrides[key];
  activeSession.shallowReset();
  window.localStorage.removeItem("uiState");
  vi.restoreAllMocks();
});

describe("closing a finished focus session", () => {
  it("records the closed session id before the reset snapshot is written", async () => {
    let resolvePersist: () => void = () => {};
    vi.spyOn(activeSession as any, "persist").mockReturnValue(
      new Promise<void>((resolve) => {
        resolvePersist = resolve;
      })
    );
    await activeSession.modify(finishedSnapshot("session-closed"), {
      isPersist: false
    });

    const closing = activeSession.close();

    expect(readClosedSessionId()).toBe("session-closed");
    resolvePersist();
    await closing;
    expect(activeSession.get().state).toBe(SessionState.NOT_STARTED);
  });

  it("does not reopen the finished modal for a closed session snapshot", async () => {
    await activeSession.modify(finishedSnapshot("session-closed"), {
      isPersist: false
    });
    await activeSession.close();
    runAction.mockClear();

    await activeSession.loader(finishedSnapshot("session-closed"));
    await activeSession.loader(
      finishedSnapshot("session-closed", SessionState.PRE_FINISHED)
    );

    expect(runAction).not.toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
    expect(activeSession.get().state).toBe(SessionState.NOT_STARTED);
  });

  it("reopens the finished modal for a finished session that was not closed", async () => {
    await activeSession.modify(finishedSnapshot("session-closed"), {
      isPersist: false
    });
    await activeSession.close();
    runAction.mockClear();

    await activeSession.loader(finishedSnapshot("session-open"));

    expect(runAction).toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
    expect(activeSession.get().state).toBe(SessionState.FINISHED);
    expect(activeSession.get().currentSessionId).toBe("session-open");
  });

  it("does not record a running session as closed when it is abandoned", async () => {
    await activeSession.modify(
      {
        ...finishedSnapshot("session-running", SessionState.FOCUS_RUNNING),
        isSessionRunning: true
      },
      { isPersist: false }
    );

    await activeSession.close();

    expect(readClosedSessionId()).toBeUndefined();
  });

  it("keeps a pre-finished session reopenable when its log is not saved", async () => {
    const { sessionStore } = await import("./session.store");
    vi.spyOn(sessionStore, "finishFocus").mockRejectedValue(
      new Error("log write failed")
    );
    await activeSession.modify(
      finishedSnapshot("session-unsaved", SessionState.PRE_FINISHED),
      { isPersist: false }
    );

    await activeSession.finishSession({ isClose: true });
    runAction.mockClear();
    await activeSession.loader(
      finishedSnapshot("session-unsaved", SessionState.PRE_FINISHED)
    );

    expect(readClosedSessionId()).toBeUndefined();
    expect(runAction).toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
  });

  it("keeps a pre-finished session reopenable when the log mutation reports a failure", async () => {
    datafnOverrides.session = {
      mutate: vi.fn().mockResolvedValue([{ ok: true }])
    };
    datafnOverrides.sessionLog = {
      mutate: vi
        .fn()
        .mockResolvedValue([{ ok: false, error: new Error("insert rejected") }])
    };
    await activeSession.modify(
      finishedSnapshot("session-rejected", SessionState.PRE_FINISHED),
      { isPersist: false }
    );

    await activeSession.finishSession({ isClose: true });
    runAction.mockClear();
    await activeSession.loader(
      finishedSnapshot("session-rejected", SessionState.PRE_FINISHED)
    );

    expect(readClosedSessionId()).toBeUndefined();
    expect(runAction).toHaveBeenCalledWith(PointronEvent.SESSION_FINISHED);
  });
});

describe("finishing focus with a rejected mutation", () => {
  async function spyOnRecents() {
    const { focusItemsStore } = await import("./session.store");
    const setState = vi.spyOn(uiState, "setState");
    const refreshRecents = vi.spyOn(focusItemsStore, "refreshRecents");
    return {
      recentsWrites: () =>
        setState.mock.calls.filter(([key]) => key === UIState.recentFocusItems),
      refreshRecents
    };
  }

  it("writes no logs and leaves recents unchanged when the session insert is rejected", async () => {
    const { sessionStore } = await import("./session.store");
    const logMutate = vi.fn().mockResolvedValue([]);
    datafnOverrides.session = {
      mutate: vi
        .fn()
        .mockResolvedValue([
          { ok: false, error: new Error("session rejected") }
        ])
    };
    datafnOverrides.sessionLog = { mutate: logMutate };
    const recents = await spyOnRecents();

    await expect(sessionStore.finishFocus()).rejects.toThrow(
      "session rejected"
    );

    expect(logMutate).not.toHaveBeenCalled();
    expect(recents.recentsWrites()).toEqual([]);
    expect(recents.refreshRecents).not.toHaveBeenCalled();
  });

  it("leaves recents unchanged when the log insert is rejected", async () => {
    const { sessionStore } = await import("./session.store");
    datafnOverrides.session = {
      mutate: vi.fn().mockResolvedValue([{ ok: true }])
    };
    datafnOverrides.sessionLog = {
      mutate: vi
        .fn()
        .mockResolvedValue([{ ok: false, error: new Error("log rejected") }])
    };
    const recents = await spyOnRecents();

    await expect(sessionStore.finishFocus()).rejects.toThrow("log rejected");

    expect(recents.recentsWrites()).toEqual([]);
    expect(recents.refreshRecents).not.toHaveBeenCalled();
  });
});

describe("closing a session synchronously", () => {
  it("dismisses the session before close() returns", async () => {
    await activeSession.modify(finishedSnapshot("session-sync"), {
      isPersist: false
    });

    const closing = activeSession.close();

    expect(closing).toBeInstanceOf(Promise);
    expect(activeSession.get().state).toBe(SessionState.NOT_STARTED);
    expect(readClosedSessionId()).toBe("session-sync");
    await expect(closing).resolves.toMatchObject({
      state: SessionState.NOT_STARTED
    });
  });

  it("waits for the reset snapshot before reporting the session closed", async () => {
    let releaseSave!: () => void;
    const saving = new Promise<void>((resolve) => { releaseSave = resolve; });
    vi.spyOn(activeSession as any, "persist").mockReturnValueOnce(saving);
    const onClosed = vi.fn();
    const closing = activeSession.close().then(onClosed);

    try {
      await Promise.resolve();
      expect(onClosed).not.toHaveBeenCalled();
    } finally {
      releaseSave();
      await closing;
    }
    expect(onClosed).toHaveBeenCalledWith(
      expect.objectContaining({ state: SessionState.NOT_STARTED })
    );
  });

  it("records and closes a pre-finished session once its log is saved", async () => {
    const { sessionStore } = await import("./session.store");
    vi.spyOn(sessionStore, "finishFocus").mockResolvedValue(undefined);
    await activeSession.modify(
      finishedSnapshot("session-pre", SessionState.PRE_FINISHED),
      { isPersist: false }
    );

    await activeSession.finishSession({ isClose: true });

    expect(activeSession.get().state).toBe(SessionState.NOT_STARTED);
    expect(readClosedSessionId()).toBe("session-pre");
  });
});
