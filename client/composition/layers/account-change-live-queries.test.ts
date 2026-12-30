import { TimeScale } from "@21n/shared-utils/datetime/period.type";
import { toSvelteStore } from "@datafn/svelte";
import { cleanup, render } from "@testing-library/svelte";
import { derived, get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PointronAction } from "@nucleum/client/config/focus-action.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { createPagedListStore } from "@nucleum/datafn/paged-list.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { analyticsConfigStore } from "@nucleum/features/focus/analytics/analytics.store";
import { advancedCompositionDraft } from "@nucleum/features/focus/advanced/composition/advancedCompositionDraft.store";
import { canSaveFocus, pointronPreferences, seedLocalPreferences } from "@nucleum/features/focus/preferences.store";
import { SessionType } from "@nucleum/features/focus/logs/log.type";
import { SessionCompositionType } from "@nucleum/features/focus/sessionComposition.type";
import { SessionState } from "@nucleum/features/focus/sessionState.enum";
import {
  activeSession,
  currentFocusItem,
  focusItemsStore,
  sessionStore
} from "@nucleum/features/focus/session.store";
import { highlightStore } from "@nucleum/features/memory/common/highlighters/highlight.store";
import { markdownSettings } from "@nucleum/features/memory/markdown/markdown.settings";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { preferences } from "@nucleum/shared-state/preferences/preferences.store";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
import { appMenuStore } from "@nucleum/shell/navigation/app-menu.store";
import { navigatorHistory } from "@nucleum/shell/navigator/navigator-history.store";
import modalEvent, { fullScreen, player } from "@nucleum/shell/overlays/modal.store";
import {
  canReadLaterPages,
  signalWhileVisible
} from "@nucleum/shell/topNav/contextZone/visible-signal";
import { liveResource } from "@nucleum/shell/topNav/tabs/live-resource";
import { connectDatafnRemote } from "../../../tests/fixtures/datafn-remote";

const focusList = vi.hoisted(() => ({
  createObjective: vi.fn<(event: CustomEvent<string>) => Promise<void>>(),
  createTask: vi.fn<(event: CustomEvent<{ label: string; objectiveId: string }>) => Promise<void>>()
}));

vi.mock("@nucleum/features/focus/elements/focusitem/AddFocusItem.svelte", () => ({
  default: (_: unknown, props: { onCreateObjective: typeof focusList.createObjective }) => {
    focusList.createObjective.mockImplementation(props.onCreateObjective);
  }
}));

vi.mock("@nucleum/features/focus/elements/focusitem/FocusItem.svelte", () => ({
  default: (_: unknown, props: { onCreateNew: typeof focusList.createTask }) => {
    focusList.createTask.mockImplementation(props.onCreateNew);
  }
}));

vi.mock("@nucleum/shared-state/resources/record-renderer", () => ({
  requireRecordRenderer: () => () => {}
}));

const taskId = (label: string) => `task:${label}`;
const nodeId = "node:account-change";
const cleanups: Array<() => void | Promise<void>> = [];
let connection = 0;

/** Holds requests until the test releases them, including on a failed assertion. */
function hold() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  cleanups.unshift(release);
  return { promise, release };
}

/** Every store has a distinct, observable value in both accounts. */
function settings(label: string, extendDuration: number) {
  const focusItem = { id: taskId(label), start: Date.now() - 2500 };
  return {
    [Resource.pointSessionSnapshotv2]: {
      ...defaultSession,
      start: focusItem.start,
      currentSessionId: `session:${label}`,
      currentFocusItem: focusItem,
      state: SessionState.FOCUS_RUNNING,
      isSessionRunning: true,
      isQuickStartOn: true
    },
    [Resource.sessionFocusItems]: { items: [{ id: focusItem.id }], removedItems: [] },
    [Resource.preferences]: { example: label },
    [Resource.pointAnalyticsConfig]: { pages: [{ id: label, label, cards: [] }] },
    [Resource.pointronPreferences]: { extendDuration },
    [Resource.highlight]: { highlighters: [{ id: label, label, color: "#00aaff" }] },
    [Resource.markdownSettings]: { callout: [{ id: label, label }] },
    [Resource.uiState]: { example: label },
    [Resource.globalPreferences]: { name: label },
    [Resource.keyboardShortcuts]: { example: { key: label } },
    [Resource.appMenu]: { nucleum: { user: [label] } },
    [Resource.navigatorHistory]: {
      version: 1,
      entries: {
        [`calendar/${label}`]: { kind: "page", opens: [], lastOpenedAt: 0, from: {} }
      }
    }
  };
}

const defaultSession = activeSession.get();

function displayedSettings() {
  return {
    session: activeSession.get().currentSessionId,
    focusItems: focusItemsStore.get().items.map((item) => item.id),
    preference: preferences.get().example,
    analytics: analyticsConfigStore.get().pages.map((page) => page.id),
    focusPreferences: pointronPreferences.get().extendDuration,
    highlights: highlightStore.get().highlighters.map((item) => item.id),
    markdown: markdownSettings.get().callout.map((item) => item.id),
    uiState: uiState.get().example,
    user: userPreferences.get().name,
    shortcut: keyboardShortcuts.get().example?.key,
    menu: appMenuStore.get().nucleum?.user,
    history: Object.keys(navigatorHistory.get().entries)
  };
}

function accountSettings(label: string, extendDuration: number) {
  return {
    session: `session:${label}`,
    focusItems: [taskId(label)],
    preference: label,
    analytics: [label],
    focusPreferences: extendDuration,
    highlights: [label],
    markdown: [label],
    uiState: label,
    user: label,
    shortcut: label,
    menu: [label],
    history: [`calendar/${label}`]
  };
}

const defaultSettings = displayedSettings();

/** The key-value record a read asks for, if it asks for one. */
function kvId(filters?: Query["filters"]) {
  return typeof filters?.id === "string" ? filters.id : filters?.id?.eq;
}

type Query = {
  resource: string;
  filters: { id?: string | { eq: string } };
  offset?: number;
  limit: number;
};

/** Serves synthetic records through the real remote query path. */
async function connect(
  label: string,
  options: {
    values?: Record<string, unknown>;
    query?: (query: Query) => void | Response | Promise<void | Response>;
    mutation?: (id: string, value: unknown) => void | Response | Promise<void | Response>;
  } = {}
) {
  const disconnect = await connectDatafnRemote(
    `user:${label}-${++connection}`,
    async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/mutation")) {
        const { id, record } = await request.json();
        return options.mutation?.(id, record?.value);
      }
      if (!pathname.endsWith("/query")) return;
      const query: Query = await request.json();
      const intercepted = await options.query?.(query);
      if (intercepted) return intercepted;
      const { resource, filters, limit, offset = 0 } = query;
      if (resource === "kv") {
        const id = kvId(filters);
        const value = id && options.values?.[id.slice(3)];
        if (value !== undefined) return records([{ id, value }]);
      }
      if (resource === "node") {
        const nodes = [
          { id: nodeId, label },
          { id: `node:${label}-later`, label: `${label} later` },
          { id: `node:${label}-last`, label: `${label} last` }
        ];
        return records(filters?.id ? nodes.slice(0, 1) : nodes.slice(offset, offset + limit));
      }
    }
  );
  cleanups.push(disconnect);
}

function records(data: unknown[]) {
  return Response.json({ ok: true, result: { data, nextCursor: null } });
}

beforeEach(() => {
  configureCommandHost({
    resolveAction: () => null,
    runAction: () => undefined,
    runResourceAction: () => undefined
  });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  activeSession.clearIntervals();
  vi.restoreAllMocks();
});

describe("account changes with live DataFn readers", () => {
  it.each(["success", "failure"])("shows defaults until the new settings read ends in %s", async (outcome) => {
    const previous = settings("previous", 9);
    const current = settings("current", 11);
    const reads = hold();
    const saving = hold();
    const saveArrived = vi.fn();
    const savedToCurrent = vi.fn();

    await connect("previous", {
      values: previous,
      mutation: async (id) => {
        saveArrived(id);
        await saving.promise;
        return Response.json({ ok: false, error: { code: "FORBIDDEN", message: "Test refusal" } }, { status: 403 });
      }
    });
    await vi.waitFor(() => expect(displayedSettings()).toEqual(accountSettings("previous", 9)));
    const timer = activeSession.timer;
    expect(timer).toBeDefined();
    expect(get(currentFocusItem)?.id).toBe(taskId("previous"));
    const clear = vi.spyOn(globalThis, "clearInterval");

    const pendingPreference = preferences.modify({ unsaved: "previous" });
    expect(preferences.get().unsaved).toBe("previous");
    await vi.waitFor(() => expect(saveArrived).toHaveBeenCalledWith(`kv:${Resource.preferences}`));

    await connect("current", {
      values: current,
      query: async () => {
        await reads.promise;
        if (outcome === "failure") {
          return Response.json({ ok: false, error: { code: "FORBIDDEN", message: "Test read refused" } }, { status: 403 });
        }
      },
      mutation: savedToCurrent
    });

    expect(displayedSettings()).toEqual(defaultSettings);
    expect(clear).toHaveBeenCalledWith(timer);
    expect(activeSession.get().isSessionRunning).toBe(false);
    expect(activeSession.get().currentFocusItem).toBeUndefined();
    expect(get(currentFocusItem)).toBeUndefined();
    expect(focusItemsStore.isInitialized).toBe(false);
    expect(activeSession.isInitialized).toBe(false);
    expect(preferences.get()).toEqual({});

    saving.release();
    await pendingPreference;
    expect(preferences.get()).toEqual({});
    reads.release();
    if (outcome === "success") {
      await vi.waitFor(() => expect(displayedSettings()).toEqual(accountSettings("current", 11)));
      expect(focusItemsStore.isInitialized).toBe(true);
      expect(activeSession.isInitialized).toBe(true);
    } else {
      const signals = Object.keys(current).map((key) => datafn.kv.signal(key));
      await vi.waitFor(() => {
        for (const signal of signals) {
          expect(signal.loading).toBe(false);
          expect(signal.error).toBeTruthy();
        }
      });
      expect(displayedSettings()).toEqual(defaultSettings);
    }
    expect(preferences.get().unsaved).toBeUndefined();
    expect(saveArrived).toHaveBeenCalledTimes(1);
    expect(savedToCurrent).not.toHaveBeenCalled();
  }, 8000);

  it("keeps an unrelated full-screen view open while the first account read is missing", async () => {
    const reads = hold();
    fullScreen.show("test-other-fullscreen");
    cleanups.push(() => fullScreen.hide(false));
    await connect("first", { query: () => reads.promise });
    expect(fullScreen.get().path).toBe("test-other-fullscreen");
    expect(activeSession.isInitialized).toBe(false);
  });

  it("restores an incoming Advanced session in full-screen Focus over a resource page", async () => {
    const read = hold();
    const current = settings("current", 11);
    current[Resource.pointSessionSnapshotv2].isQuickStartOn = false;
    const previousUrl = window.location.href;
    window.history.replaceState(null, "", "/calendar?page=node%3Aforeground&max=true");
    cleanups.push(() => window.history.replaceState(null, "", previousUrl));
    cleanups.push(() => fullScreen.hide(false));

    await connect("current", { values: current, query: () => read.promise });
    read.release();

    await vi.waitFor(() => expect(activeSession.get().isSessionRunning).toBe(true));
    expect(fullScreen.get().path).toBe(PointronAction.FULL_SCREEN_FOCUS);
    expect(player.get().isMiniOn).toBe(false);
  });

  it("clears inactive Focus configuration before the new account read settles", async () => {
    const reads = hold();
    const saved = vi.fn();
    await connect("previous");
    await vi.waitFor(() => expect(activeSession.isInitialized).toBe(true));
    const composition = {
      ...defaultSession.composition,
      focusDuration: 17 * 60,
      breakReminder: 5 * 60
    };
    advancedCompositionDraft.set(composition);
    cleanups.push(() => advancedCompositionDraft.set(undefined));
    await activeSession.modify(
      { composition, plannedDuration: 17 * 60 },
      { isPersist: false }
    );
    expect(activeSession.get().currentSessionId).toBeUndefined();
    expect(activeSession.get().composition.focusDuration).toBe(17 * 60);

    fullScreen.show("test-other-fullscreen");
    cleanups.push(() => fullScreen.hide(false));
    await connect("current", { query: () => reads.promise, mutation: saved });

    expect(activeSession.isInitialized).toBe(false);
    expect(activeSession.get()).toEqual({
      ...defaultSession,
      composition: {
        ...defaultSession.composition,
        breakReminder: seedLocalPreferences.breakReminder
      }
    });
    expect(get(advancedCompositionDraft)).toEqual(activeSession.get().composition);
    expect(fullScreen.get().path).toBe("test-other-fullscreen");
    expect(saved).not.toHaveBeenCalled();
  });

  it("dismisses the previous account's end-time editor while the first read is held", async () => {
    const reads = hold();
    await connect("previous");
    await vi.waitFor(() => expect(activeSession.isInitialized).toBe(true));
    advancedCompositionDraft.set({ ...defaultSession.composition });
    cleanups.push(() => advancedCompositionDraft.set(undefined));
    modalEvent.notify({
      path: PointronAction.COMPOSE_BY_END_TIME_MODAL,
      isShow: true
    });
    modalEvent.notify({ path: "test-other-modal", isShow: true });
    const onModal = vi.fn();
    cleanups.push(modalEvent.subscribe(onModal), modalEvent.reset);

    await connect("current", { query: () => reads.promise });

    expect(activeSession.isInitialized).toBe(false);
    expect(onModal).toHaveBeenCalledWith(
      expect.objectContaining({
        path: PointronAction.COMPOSE_BY_END_TIME_MODAL,
        isShow: false
      })
    );
    expect(onModal).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "test-other-modal", isShow: false })
    );
  });

  it("dismisses the Focus composition modal before it has a shared draft", async () => {
    const reads = hold();
    await connect("previous");
    await vi.waitFor(() => expect(activeSession.isInitialized).toBe(true));
    expect(get(advancedCompositionDraft)).toBeUndefined();
    modalEvent.notify({
      path: PointronAction.COMPOSE_TIME_MODAL,
      isShow: true
    });
    const onModal = vi.fn();
    cleanups.push(modalEvent.subscribe(onModal), modalEvent.reset);

    await connect("current", { query: () => reads.promise });

    expect(onModal).toHaveBeenCalledWith(
      expect.objectContaining({
        path: PointronAction.COMPOSE_TIME_MODAL,
        isShow: false
      })
    );
  });

  it.each(["open", "closed"])("restarts the Custom editor once with the account's reminder while it is %s", async (editor) => {
    const preferenceRead = hold();
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    vi.stubGlobal("Notification", { permission: "granted" });
    cleanups.push(
      () => { vi.unstubAllGlobals(); },
      () => advancedCompositionDraft.set(undefined),
      () => fullScreen.hide(false)
    );
    if (editor === "open") {
      advancedCompositionDraft.set({ ...defaultSession.composition, focusDuration: 17 * 60, breakReminder: 5 * 60 });
    }

    await connect("current", {
      values: { [Resource.pointronPreferences]: { breakReminder: 42 * 60 } },
      query: async ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) await preferenceRead.promise;
      }
    });
    await vi.waitFor(() => expect(activeSession.isInitialized).toBe(true));
    const { accountComposition } = activeSession;
    expect(get(accountComposition)?.breakReminder).toBe(seedLocalPreferences.breakReminder);

    preferenceRead.release();
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    const composition = { ...defaultSession.composition, breakReminder: 42 * 60 };
    expect(get(accountComposition)).toEqual(composition);
    expect(activeSession.get().composition).toEqual(composition);
    expect(get(advancedCompositionDraft)).toEqual(editor === "open" ? composition : undefined);

    await activeSession.startSession();
    expect(activeSession.get().composition).toEqual(composition);
  });

  it("keeps Custom changes local while a running countdown is loading", async () => {
    const read = hold();
    const current = settings("current", 11);
    const snapshot = current[Resource.pointSessionSnapshotv2];
    snapshot.type = SessionType.COUNTDOWN;
    snapshot.plannedDuration = 17 * 60;
    snapshot.composition = {
      ...snapshot.composition,
      type: SessionCompositionType.TOTAL_DURATION,
      totalDuration: snapshot.plannedDuration
    };
    snapshot.currentBlockId = snapshot.intervals[0].id;
    snapshot.intervals = [{
      ...snapshot.intervals[0],
      start: snapshot.start,
      duration: snapshot.plannedDuration
    }];
    const saved = vi.fn();
    advancedCompositionDraft.set(defaultSession.composition);
    cleanups.push(() => advancedCompositionDraft.set(undefined));
    await connect("current", {
      values: current,
      query: () => read.promise,
      mutation: saved
    });
    const composition = {
      ...activeSession.get().composition,
      type: SessionCompositionType.COUNTUP
    };
    advancedCompositionDraft.set(composition);
    await activeSession.modify({ composition }, { isPersist: false });
    activeSession.onComposeComplete(false);

    expect(activeSession.get().type).toBe(SessionType.COUNTUP);
    expect(saved).not.toHaveBeenCalled();
    read.release();
    await vi.waitFor(() => expect(activeSession.get().currentSessionId).toBe(snapshot.currentSessionId));

    expect(activeSession.get().isSessionRunning).toBe(true);
    expect(activeSession.get().type).toBe(SessionType.COUNTDOWN);
    expect(activeSession.get().composition).toEqual(snapshot.composition);
    expect(activeSession.get().plannedDuration).toBe(snapshot.plannedDuration);
    expect(saved).not.toHaveBeenCalled();
  });

  const focusReads = [
    Resource.pointSessionSnapshotv2,
    Resource.sessionFocusItems,
    Resource.pointronPreferences
  ];
  const composeScope = { scope: UIStateScope.DEVICE };

  it.each(focusReads.flatMap((resource) => [false, true].map((failed) => ({ resource, failed }))))(
    "refuses Focus actions with the $resource read pending or failed ($failed)",
    async ({ resource, failed }) => {
      await connect("previous");
      await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
      const read = hold();
      const requested = vi.fn();
      const saved = vi.fn();
      const messages = () => get(toasts).filter(({ id }) => id === "focus-save-refused");
      const success = vi.spyOn(toasts, "success");
      vi.stubGlobal("Notification", { permission: "granted" });
      cleanups.push(() => {
        vi.unstubAllGlobals();
        toasts.reset();
        fullScreen.hide(false);
        advancedCompositionDraft.set(undefined);
      });

      const preset = { ...seedLocalPreferences.presets[0], id: "test-preset", objectives: ["objective:preset"] };
      const removable = { ...preset, id: "test-removable" };
      const existing = { id: taskId("current"), blocks: [{ start: 1000, end: 2000 }] };
      const removed = { id: taskId("archived"), blocks: [{ start: 3000, end: 4000 }] };
      const snapshot = settings("current", 11)[Resource.pointSessionSnapshotv2];
      if (resource === Resource.sessionFocusItems) {
        Object.assign(snapshot, { state: SessionState.FINISHED, isSessionRunning: false });
      }
      const values = {
        [Resource.pointSessionSnapshotv2]: snapshot,
        [Resource.sessionFocusItems]: { items: [existing], removedItems: [removed] },
        [Resource.pointronPreferences]: { extendDuration: 11, presets: [preset, removable] }
      };
      let rejectRead = failed;
      const received = new Set<string>();
      await connect("current", {
        values,
        query: async ({ resource: queryResource, filters }) => {
          const id = kvId(filters);
          if (queryResource !== "kv" || !id) return;
          if (id === `kv:${resource}`) {
            requested();
            await read.promise;
            if (rejectRead) return Response.json(
              { ok: false, error: { code: "FORBIDDEN", message: "Test read refused" } },
              { status: 403 }
            );
          }
          received.add(id);
        },
        mutation: saved
      });
      await vi.waitFor(() => {
        expect(requested).toHaveBeenCalled();
        for (const settled of focusReads.filter((key) => key !== resource))
          expect(received).toContain(`kv:${settled}`);
      });

      const actions = [
        ["start", () => activeSession.startSession(), Resource.pointSessionSnapshotv2],
        ["choose a preset", () => activeSession.onPresetSelection(preset), Resource.pointSessionSnapshotv2],
        ["add an objective", () => focusItemsStore.addObjective("objective:other"), Resource.sessionFocusItems],
        ["add a task", () => focusItemsStore.addTask(taskId("other")), Resource.sessionFocusItems],
        ["focus an objective", () => activeSession.focusObjective("objective:focus"), Resource.pointSessionSnapshotv2],
        ["focus a task", () => activeSession.focusTask(taskId("focus")), Resource.pointSessionSnapshotv2],
        ["save a preset", () => activeSession.saveCurrentCompositionAsPreset({ name: "New preset", objectives: [] }), Resource.pointronPreferences],
        ["change a preset", () => pointronPreferences.updatePreset({ ...preset, name: "Updated" }), Resource.pointronPreferences],
        ["remove a preset", () => pointronPreferences.removePreset(removable.id), Resource.pointronPreferences],
        ["change a duration", () => pointronPreferences.updateManualEntryQuickDurations([10, 20]), Resource.pointronPreferences],
        ["change a target", () => pointronPreferences.modify({ horizonTargets: [{ scale: TimeScale.DAYS, target: 90 }] }), Resource.pointronPreferences],
        ["quick start", () => activeSession.quickStart("objective:quick"), Resource.sessionFocusItems]
      ] as const;

      const stopped = [
        ["finish", () => activeSession.finishSession()],
        ["close", () => activeSession.close()],
        ["add a new task", () => focusItemsStore.addNewTask("Test task")]
      ] as const;

      async function expectRefusals() {
        for (const [name, action] of [...actions, ...stopped]) {
          toasts.reset();
          await action();
          expect(messages(), name).toHaveLength(1);
        }
        toasts.reset();
        expect(activeSession.get().isSessionRunning).toBe(true);
        expect(saved).not.toHaveBeenCalled();
        expect(success).not.toHaveBeenCalled();
      }

      await expectRefusals();
      if (failed) {
        const signal = datafn.kv.signal(resource);
        read.release();
        await vi.waitFor(() => expect(signal.error).toBeTruthy());
        await expectRefusals();
        rejectRead = false;
        await datafn.switchContext({ clientId: "current-reconnect" });
      } else {
        read.release();
      }

      await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
      expect(saved).not.toHaveBeenCalled();
      expect(activeSession.get()).toMatchObject({
        currentSessionId: snapshot.currentSessionId,
        isSessionRunning: snapshot.isSessionRunning,
        state: snapshot.state
      });
      expect(focusItemsStore.get()).toMatchObject({ items: [existing], removedItems: [removed] });
      expect(pointronPreferences.get().presets).toMatchObject([preset, removable]);

      for (const [name, action, key] of actions) {
        saved.mockClear();
        await action();
        await vi.waitFor(() => expect(saved, name).toHaveBeenCalledWith(
          `kv:${key}`, expect.anything()
        ));
        expect(messages(), name).toEqual([]);
      }
    }
  );

  it("retries a refused recents refresh quietly after the first reads", async () => {
    const read = hold();
    const saved = vi.fn();
    const queried = vi.fn();
    cleanups.push(toasts.reset);
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    toasts.reset();
    await connect("current", {
      query: async ({ resource, filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) await read.promise;
        if (resource === "objective") {
          queried();
          return records([{ id: "objective:recent", label: `Recent ${queried.mock.calls.length}` }]);
        }
      },
      mutation: saved
    });
    await datafn.kv.set(Resource.sessionFocusItems, {
      items: [{ id: taskId("current") }],
      removedItems: []
    });
    await vi.waitFor(() => expect(focusItemsStore.get().items[0]?.id).toBe(taskId("current")));
    saved.mockClear();
    await focusItemsStore.refreshRecents([{ id: "objective:recent", startUnix: 1000 }]);
    expect(saved).not.toHaveBeenCalled();
    read.release();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(`kv:${Resource.sessionFocusItems}`, {
      recents: [{ id: "objective:recent", item: { id: "objective:recent", label: "Recent 2" }, startUnix: 1000 }]
    }));

    expect(focusItemsStore.get().items.map((item) => item.id)).toEqual([taskId("current")]);
    expect(queried).toHaveBeenCalledTimes(2);
    expect(get(toasts)).toEqual([]);
  });

  it.each(focusReads)("retries the failed %s read on a refused press without switching context", async (resource) => {
    let attempts = 0;
    const key = `kv:${resource}`;
    const saved = vi.fn();
    cleanups.push(toasts.reset);
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      query: ({ filters }) => {
        if (kvId(filters) === key && ++attempts === 1)
          return Response.json({ ok: false, error: { code: "FORBIDDEN", message: "Test read refused" } }, { status: 403 });
      },
      mutation: saved
    });
    const signal = datafn.kv.signal(resource);
    await vi.waitFor(() => expect(signal.error).toBeTruthy());
    await focusItemsStore.addNewTask("Test refused task");
    expect(get(toasts).map(({ id }) => id)).toEqual(["focus-save-refused"]);
    expect(saved).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await pointronPreferences.modify({ extendDuration: 19 });
    expect(saved).toHaveBeenCalledWith(`kv:${Resource.pointronPreferences}`, { extendDuration: 19 });
  });

  it.each(["ignores the cached default during retry", "restores the last snapshot once"])("%s", async (behavior) => {
    const read = hold();
    const key = Resource.pointSessionSnapshotv2;
    const signal = datafn.kv.signal(key);
    let attempts = 0;
    cleanups.push(toasts.reset);
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      values: settings("current", 11),
      query: async ({ filters }) => {
        if (kvId(filters) !== `kv:${key}`) return;
        if (++attempts === 1) return new Response(null, { status: 403 });
        await read.promise;
      }
    });
    await vi.waitFor(() => expect(signal.error).toBeTruthy());
    const load = vi.spyOn(activeSession, "loader");
    expect(canSaveFocus()).toBe(false);
    if (behavior === "ignores the cached default during retry") {
      await vi.waitFor(() => expect(attempts).toBe(2));
      expect(load).not.toHaveBeenCalled();
      expect(activeSession.isInitialized).toBe(false);
    }
    await vi.waitFor(() => expect(displayedSettings()).toMatchObject({ focusItems: [taskId("current")], focusPreferences: 11 }));
    read.release();
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    if (behavior === "restores the last snapshot once") {
      expect(load.mock.calls.filter(([saved]) => saved?.currentSessionId === "session:current")).toHaveLength(1);
      expect(activeSession.get().totalElapsed).toBeGreaterThan(0);
    }
  });

  it.each(["objective", "task"] as const)("refuses creation of a %s in the Focus list with one message and no writes", async (kind) => {
    const read = hold();
    const saved = vi.fn();
    cleanups.push(cleanup, toasts.reset);
    focusList.createObjective.mockReset();
    focusList.createTask.mockReset();
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      values: { [Resource.sessionFocusItems]: { items: [{ id: "objective:listed" }], removedItems: [] } },
      query: async ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) await read.promise;
      },
      mutation: saved
    });
    await vi.waitFor(() => expect(focusItemsStore.isInitialized).toBe(true));
    const { default: FocusItemList } = await import("@nucleum/features/focus/elements/focusitem/FocusItemList.svelte");
    render(FocusItemList, { props: { isInEditMode: true } });
    const create = kind === "objective" ? focusList.createObjective : focusList.createTask;
    await vi.waitFor(() => expect(create.getMockImplementation()).toBeDefined());
    if (kind === "objective")
      await focusList.createObjective(new CustomEvent("createObjective", { detail: "Test objective" }));
    else
      await focusList.createTask(new CustomEvent("createNew", { detail: { label: "Test task", objectiveId: "objective:listed" } }));
    expect(saved).not.toHaveBeenCalled();
    expect(get(toasts).map(({ id }) => id)).toEqual(["focus-save-refused"]);
  });

  it("clears a refused focus item from the running session when the saved snapshot had none", async () => {
    const read = hold();
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    const snapshot = { ...settings("current", 11)[Resource.pointSessionSnapshotv2], currentFocusItem: undefined };
    await connect("current", {
      values: { [Resource.pointSessionSnapshotv2]: snapshot },
      query: async ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) await read.promise;
      }
    });
    cleanups.push(toasts.reset);
    await vi.waitFor(() => expect(activeSession.get().currentSessionId).toBe(snapshot.currentSessionId));
    await activeSession.startTask(taskId("refused"));
    expect(activeSession.get().currentFocusItem?.id).toBe(taskId("refused"));
    read.release();
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    expect(get(currentFocusItem)).toBeUndefined();
    expect(activeSession.get().currentFocusItem).toBeUndefined();
  });

  it("shows one error and keeps the preset dialog open while Focus reads", async () => {
    const read = hold();
    const saved = vi.fn();
    cleanups.push(cleanup, toasts.reset);
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      query: ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) return read.promise;
      },
      mutation: saved
    });
    const { fireEvent, act } = await import("@testing-library/svelte");
    const { default: PresetSaveConfirmationModal } = await import("@nucleum/features/focus/advanced/presets/PresetSaveConfirmationModal.svelte");
    const savePreset = vi.spyOn(activeSession, "saveCurrentCompositionAsPreset");
    const hide = vi.spyOn(modalEvent, "hide");
    const dialog = render(PresetSaveConfirmationModal);
    await fireEvent.click(dialog.getByRole("button", { name: /^Save\b/ }));
    await act(async () => { await savePreset.mock.results[0].value; });
    expect(get(toasts).map(({ id }) => id)).toEqual(["focus-save-refused"]);
    expect(dialog.queryByText("[object Object]")).toBeNull();
    expect(hide).not.toHaveBeenCalledWith(PointronAction.SAVE_PRESET_MODAL);
    expect(saved).not.toHaveBeenCalled();
  });

  it("closes the preset dialog when the account changes, but not on a reconnect", async () => {
    cleanups.push(cleanup, toasts.reset);
    await connect("previous", {
      values: { [Resource.sessionFocusItems]: { items: [{ id: "objective:previous" }], removedItems: [] } },
      query: ({ resource }) =>
        resource === "objective" ? records([{ id: "objective:previous", label: "Previous objective" }]) : undefined
    });
    await vi.waitFor(() => expect(focusItemsStore.get().items).toHaveLength(1));
    const { default: PresetSaveConfirmationModal } = await import("@nucleum/features/focus/advanced/presets/PresetSaveConfirmationModal.svelte");
    const hide = vi.spyOn(modalEvent, "hide");
    render(PresetSaveConfirmationModal);
    await datafn.switchContext({ clientId: "previous-reconnect" });
    expect(hide).not.toHaveBeenCalledWith(PointronAction.SAVE_PRESET_MODAL);
    await connect("current");
    expect(hide).toHaveBeenCalledWith(PointronAction.SAVE_PRESET_MODAL);
  });

  it("refuses an idle Quick Focus while Focus reads", async () => {
    const read = hold();
    cleanups.push(toasts.reset);
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      query: ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) return read.promise;
      }
    });
    await vi.waitFor(() => expect(activeSession.isInitialized).toBe(true));
    vi.stubGlobal("Notification", { permission: "granted" });
    cleanups.push(() => { vi.unstubAllGlobals(); });
    await activeSession.quickStart("objective:early");
    expect(activeSession.get().isSessionRunning).toBe(false);
    expect(get(currentFocusItem)).toBeUndefined();
    expect(get(toasts).map(({ id }) => id)).toEqual(["focus-save-refused"]);
  });

  it("saves a countdown that ran out during the first reads once they end", async () => {
    const read = hold();
    const saved = vi.fn();
    const current = settings("current", 11);
    const snapshot = current[Resource.pointSessionSnapshotv2];
    const start = Date.now() - 120_000;
    Object.assign(snapshot, {
      type: SessionType.COUNTDOWN,
      start,
      plannedDuration: 60,
      currentBlockId: snapshot.intervals[0].id,
      intervals: [{ ...snapshot.intervals[0], start, duration: 60 }]
    });
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    await connect("current", {
      values: current,
      query: ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) return read.promise;
      },
      mutation: saved
    });
    await vi.waitFor(() => expect(activeSession.get().state).toBe(SessionState.PRE_FINISHED));
    expect(saved).not.toHaveBeenCalled();
    read.release();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(
      `kv:${Resource.pointSessionSnapshotv2}`,
      { state: SessionState.PRE_FINISHED, isSessionRunning: false }
    ));
  });

  it.each([Resource.pointronPreferences, Resource.pointSessionSnapshotv2])(
    "keeps the default quick durations after the %s read ends",
    async (held) => {
      const read = hold();
      const saved = vi.fn();
      await connect("previous");
      await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
      await connect("current", {
        values: { [Resource.pointronPreferences]: { extendDuration: 11, manualEntryQuickDurations: [] } },
        query: ({ filters }) => {
          if (kvId(filters) === `kv:${held}`) return read.promise;
        },
        mutation: saved
      });
      if (held !== Resource.pointronPreferences)
        await vi.waitFor(() => expect(pointronPreferences.get().extendDuration).toBe(11));
      await pointronPreferences.setSeedManualEntryQuickDurations();
      expect(saved).not.toHaveBeenCalled();
      read.release();
      const manualEntryQuickDurations = [10, 15, 30, 60, 120];
      await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(
        `kv:${Resource.pointronPreferences}`, { manualEntryQuickDurations }
      ));
      expect(pointronPreferences.get().manualEntryQuickDurations).toEqual(manualEntryQuickDurations);
    }
  );

  it("discards recents when the account changes during their read", async () => {
    const read = hold();
    const requested = vi.fn();
    const saved = vi.fn();
    await connect("previous", {
      query: async ({ resource }) => {
        if (resource !== "objective") return;
        requested();
        await read.promise;
        return records([{ id: "objective:previous", label: "Previous account" }]);
      }
    });
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    const refreshing = focusItemsStore.refreshRecents([{ id: "objective:previous", startUnix: 1000 }]);
    await vi.waitFor(() => expect(requested).toHaveBeenCalled());
    await connect("current", { mutation: saved });
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    read.release();
    await refreshing;
    expect(focusItemsStore.get().recents).toBeUndefined();
    expect(saved).not.toHaveBeenCalled();
  });

  it.each(["abandoned", "pending"] as const)("scopes a %s Quick Focus switch to its initiating account", async (when) => {
    const read = hold();
    const finishing = vi.spyOn(sessionStore, "finishFocus").mockReturnValueOnce(read.promise).mockResolvedValue(undefined);
    await connect("previous", { values: settings("previous", 11) });
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    const finish = activeSession.finishSession({ isQuickStartSwitch: true });
    await vi.waitFor(() => expect(finishing).toHaveBeenCalledOnce());
    const switching = when === "pending" ? activeSession.quickStart("objective:previous-switch") : finish;
    const incoming = settings("current", 11);
    await connect("current", { values: incoming });
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    read.release();
    await switching;
    if (when === "pending") {
      expect(finishing).toHaveBeenCalledOnce();
      expect(activeSession.get().currentSessionId).toBe("session:current");
    } else {
      vi.stubGlobal("Notification", { permission: "granted" });
      cleanups.push(() => {
        vi.unstubAllGlobals();
      });
      await activeSession.quickStart("objective:current-switch");
      expect(get(currentFocusItem)?.id).toBe("objective:current-switch");
    }
  });

  it("rechecks Focus saves after waiting to switch to Quick Focus", async () => {
    const finish = hold();
    const snapshot = hold();
    const prefs = hold();
    const finishing = vi.spyOn(sessionStore, "finishFocus").mockReturnValueOnce(finish.promise);
    await connect("previous", { values: settings("previous", 11) });
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    void activeSession.finishSession({ isQuickStartSwitch: true });
    await vi.waitFor(() => expect(finishing).toHaveBeenCalledOnce());
    await connect("current", {
      values: settings("current", 11),
      query: ({ filters }) => {
        if (kvId(filters) === `kv:${Resource.pointSessionSnapshotv2}`) return snapshot.promise;
        if (kvId(filters) === `kv:${Resource.pointronPreferences}`) return prefs.promise;
      }
    });
    vi.stubGlobal("Notification", { permission: "granted" });
    cleanups.push(toasts.reset, () => { vi.unstubAllGlobals(); });
    expect(activeSession.get().isSessionRunning).toBe(false);
    const switching = activeSession.quickStart("objective:switch");
    snapshot.release();
    await vi.waitFor(() => expect(activeSession.get().currentSessionId).toBe("session:current"));
    finish.release();
    await switching;
    expect(activeSession.get()).toMatchObject({ currentSessionId: "session:current", isSessionRunning: true });
  });

  it("gives each account its own empty Focus item lists", async () => {
    await connect("previous");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    const defaultItems = focusItemsStore.get();
    const source = datafn.kv.signal<typeof defaultItems>(Resource.sessionFocusItems);
    await focusItemsStore.addObjective("objective:previous");
    expect(defaultItems.items.map(({ id }) => id)).toEqual(["objective:previous"]);
    await connect("current");
    await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
    expect(focusItemsStore.get().items).toEqual([]);
    expect(focusItemsStore.get().removedItems).not.toBe(source.get()?.removedItems);
  });

  it("observes the timer tab from the incoming account after its own read", async () => {
    const read = hold();
    const key = uiState.resolveKey(UIState.focusAdvancedComposeMode, composeScope);
    const tab = uiState.observeState(UIState.focusAdvancedComposeMode, composeScope);
    const seen = vi.fn();
    cleanups.push(tab.subscribe(seen));
    await connect("previous", { values: { [Resource.uiState]: { [key]: 0 } } });
    await vi.waitFor(() => expect(seen).toHaveBeenLastCalledWith(0));
    await connect("current", {
      values: { [Resource.uiState]: { [key]: 1 } },
      query: () => read.promise
    });
    expect(seen).toHaveBeenLastCalledWith(undefined);
    read.release();
    await vi.waitFor(() => expect(seen).toHaveBeenLastCalledWith(1));
  });

  it("clears visible and hidden lists, a pager, a tab and a reopened store before the new read settles", async () => {
    const reads = hold();
    const laterPage = hold();
    const requestedLaterPage = vi.fn();
    await connect("previous", {
      query: async ({ resource, offset }) => {
        if (resource === "node" && offset === 2) {
          requestedLaterPage();
          await laterPage.promise;
        }
      }
    });
    const query = { limit: 1, sort: ["id"] };
    const source = () => datafn.node.signal(query);
    const shown = writable(true);
    const followReturning = vi.fn(source);
    const returning = signalWhileVisible(followReturning, {
      isVisible: shown,
      resources: ["node"]
    });
    const visible = signalWhileVisible(source, {
      isVisible: writable(true),
      resources: ["node"]
    });
    const followingVisibility = writable(true);
    const tab = liveResource(nodeId);
    const reopened = toSvelteStore(source());
    const stopReopened = reopened.subscribe(() => {});
    cleanups.push(stopReopened);
    cleanups.push(returning.subscribe(() => {}), visible.subscribe(() => {}), tab.subscribe(() => {}));
    await vi.waitFor(() => expect(returning.get()?.[0]?.label).toBe("previous"));

    shown.set(false);
    await datafn.node.mutate({
      operation: "insert",
      id: "node:hide-query",
      record: { label: "Hide the query", contentType: "SIMPLE_TEXT" }
    });
    const following = signalWhileVisible(source, {
      isVisible: followingVisibility,
      resources: ["node"]
    });
    cleanups.push(following.subscribe(() => {}));
    await vi.waitFor(() => {
      expect(visible.get()?.[0]?.label).toBe("previous");
      expect(following.get()?.[0]?.label).toBe("previous");
      expect(get(tab).resource?.label).toBe("previous");
      expect(get(reopened).data?.[0]?.label).toBe("previous");
    });
    followingVisibility.set(false);
    stopReopened();

    const pager = createPagedListStore({
      pageSize: 1,
      fetchPage: async ({ offset, limit }) => {
        const result = await datafn.node.query({ ...query, offset, limit });
        return result.data ?? [];
      }
    });
    const firstPage = toSvelteStore(visible, { initialData: [] });
    cleanups.push(firstPage.subscribe(({ data }) => pager.setFirstPage(data)));
    await pager.loadMore();
    expect(get(pager).items).toHaveLength(2);
    const stalePage = pager.loadMore();
    await vi.waitFor(() => expect(requestedLaterPage).toHaveBeenCalledTimes(1));

    await connect("current", { query: () => reads.promise });
    expect(visible.get()).toBeUndefined();
    expect(following.get()).toBeUndefined();
    expect(returning.get()).toBeUndefined();
    shown.set(true);
    expect(returning.loading).toBe(true);
    await vi.waitFor(() => expect(followReturning).toHaveBeenCalledTimes(3));
    expect(get(pager).items).toEqual([]);
    expect(get(tab)).toMatchObject({ resource: undefined, isResolved: false });
    expect(get(reopened)).toMatchObject({ data: undefined, loading: true });

    laterPage.release();
    await stalePage;
    expect(get(pager).items).toEqual([]);

    reads.release();
    await vi.waitFor(() => {
      expect(visible.get()?.[0]?.label).toBe("current");
      expect(following.get()?.[0]?.label).toBe("current");
      expect(returning.get()?.[0]?.label).toBe("current");
      expect(get(pager).items).toHaveLength(1);
      expect(get(tab).resource?.label).toBe("current");
    });
  }, 8000);

  it("hands a reader that joins during the change nothing of the previous account", async () => {
    const reads = hold();
    await connect("previous");
    const first = datafn.kv.signal(Resource.preferences, { defaultValue: {} });
    let isChanging = false;
    const seen = vi.fn();
    const view = signalWhileVisible(() => datafn.node.signal({ limit: 1, sort: ["id"] }), {
      isVisible: writable(true),
      resources: ["node"]
    });
    cleanups.push(first.subscribe(() => {
      if (!isChanging) return;
      isChanging = false;
      cleanups.push(view.subscribe(seen));
    }));
    cleanups.push(view.subscribe(() => {}));
    await vi.waitFor(() => expect(view.get()?.[0]?.label).toBe("previous"));
    isChanging = true;
    await connect("current", { query: () => reads.promise });
    expect(isChanging).toBe(false);
    expect(seen.mock.calls.filter(([value]) => value !== undefined)).toEqual([]);
    reads.release();
    await vi.waitFor(() => expect(seen.mock.lastCall?.[0]?.[0]?.label).toBe("current"));
  });

  it("ends a returning list's catch-up when its account changes", async () => {
    const previousRead = hold();
    const currentRead = hold();
    const catchUpRequested = vi.fn();
    let holdCatchUp = false;
    await connect("previous", {
      query: ({ resource, offset }) => {
        if (holdCatchUp && resource === "node" && !offset) {
          catchUpRequested();
          return previousRead.promise;
        }
      }
    });

    const query = { limit: 1, sort: ["id"] };
    const isVisible = writable(true);
    const isCatchingUp = writable(false);
    const pager = createPagedListStore({
      pageSize: 1,
      canRead: canReadLaterPages(isVisible, isCatchingUp),
      fetchPage: async ({ offset, limit }) => {
        const result = await datafn.node.query({ ...query, offset, limit });
        return result.data ?? [];
      }
    });
    const firstPage = toSvelteStore(signalWhileVisible(() => datafn.node.signal(query), {
      isVisible,
      isCatchingUp,
      resources: ["node"]
    }), { initialData: [] });
    const pageReady = derived([firstPage, isCatchingUp], ([page, catchingUp]) =>
      catchingUp ? undefined : (page.data ?? [])
    );
    cleanups.push(pageReady.subscribe((page) => {
      if (page !== undefined) pager.setFirstPage(page);
    }));
    await vi.waitFor(() => expect(get(pager).items).toMatchObject([{ label: "previous" }]));
    await pager.loadMore();
    expect(get(pager).items).toHaveLength(2);

    isVisible.set(false);
    await datafn.node.mutate({
      operation: "insert",
      id: "node:catch-up-query",
      record: { label: "List change while hidden", contentType: "SIMPLE_TEXT" }
    });
    holdCatchUp = true;
    isVisible.set(true);
    await vi.waitFor(() => expect(catchUpRequested).toHaveBeenCalled());
    expect(get(isCatchingUp)).toBe(true);

    await connect("current", { query: () => currentRead.promise });
    expect(get(isCatchingUp)).toBe(false);
    expect(get(pager).items).toEqual([]);

    previousRead.release();
    currentRead.release();
    await vi.waitFor(() => expect(get(pager).items).toMatchObject([{ label: "current" }]));
  }, 8000);

  it("keeps an open reader's value through a switch inside its namespace", async () => {
    const reads = hold();
    let isHeld = false;
    await connect("same", { query: () => isHeld ? reads.promise : undefined });
    const signal = datafn.node.signal({ limit: 1 });
    const shown = vi.fn();
    cleanups.push(signal.subscribe(shown));
    await vi.waitFor(() => expect(signal.get()?.[0]?.label).toBe("same"));
    shown.mockClear();

    isHeld = true;
    await datafn.switchContext({ clientId: "same-account-connection" });
    expect(signal.get()?.[0]?.label).toBe("same");
    reads.release();
    await vi.waitFor(() => expect(signal.loading).toBe(false));
    expect(shown).not.toHaveBeenCalledWith(undefined);
  });
});
