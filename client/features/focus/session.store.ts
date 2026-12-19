import {
  refreshSessionNotifications,
  publishSessionNotifications
} from "./notifications/session-notifications";
import { buildSessionCompletion } from "./session-completion";
import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  type IActiveSessionStore,
  type IFocusItemsStore,
  type ISessionInterval,
  BlockType,
  type ICurrentFocusItem
} from "@nucleum/features/focus/session.type";
import {
  generateIntervalsFromComposition,
  getTotalsFromComposition,
  refreshPredefinedIntervalsStartTime
} from "@nucleum/features/focus/composition.utils";
import { get, writable } from "svelte/store";
import { SessionState } from "@nucleum/features/focus/sessionState.enum";
import { pointronPreferences } from "@nucleum/features/focus/preferences.store";
import {
  SessionCompositionType,
  type SessionComposition,
  BreakCompositionType
} from "@nucleum/features/focus/sessionComposition.type";
import modalEvent, {
  fullScreen,
  player
} from "@nucleum/shell/overlays/modal.store";
import {
  toasts,
  fullPageLoadingScreen
} from "@nucleum/shared-state/notifications/notification.store";
import { appEvents } from "@nucleum/shared-state/events/app-events.store";
import { scheduledNotifications } from "./notifications/scheduled-notifications.store";
import { deepCopy, isValidArrayWithData } from "@21n/shared-utils/obj.utils";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import {
  SessionType,
  type ISessionLogCapture
} from "@nucleum/features/focus/logs/log.type";
import { createSessionItemRelationRefs } from "@nucleum/features/focus/logs/session-items.utils";
import context from "@nucleum/client/runtime/context.store";
import { PointronEvent } from "@nucleum/shared-state/events/focus-event.enum";
import { PointronAction } from "@nucleum/client/config/focus-action.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { advancedCompositionDraft } from "@nucleum/features/focus/advanced/composition/advancedCompositionDraft.store";
import { ObservableStore } from "@nucleum/datafn/observable-store";
import {
  determineResourceType,
  isSameResource,
  resourceInList
} from "@nucleum/datafn/resource.utils";
import { postDataToParent } from "@nucleum/client/runtime/embed/embed.utils";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import {
  UIState,
  UIStateScope
} from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import { removeDuplicatesFilter } from "@nucleum/datafn/resource.utils";
import { EmbedDataMessage } from "@nucleum/client/runtime/embed/embedMessage.enum";
import { StoreDataType } from "@nucleum/schema/legacy/store-data-type.enum";
import { resolveSessionDate } from "@nucleum/schema/focus-session";
import {
  resolveSessionNumber,
  normalizeSavedSessionStore
} from "@nucleum/features/focus/session-snapshot";
import {
  fingerprintFocusItems,
  FocusItemsStore
} from "@nucleum/features/focus/session-items.store";

/** @deprecated */
export const todayFocusStore = initTodayFocus();

function initTodayFocus() {
  const { subscribe, set, update } = writable<{
    focus: number;
    streak: number;
  }>();
  return {
    subscribe,
    set,
    incrementTodayFocus: (x: number) => {
      update((n: { focus: number; streak: number }) => {
        n.focus += x;
        return n;
      });
    }
  };
}

/**
 * @deprecated - use preset name from preset item instead
 */
export const newPresetLabel = writable<string>("");

export const currentFocusItem = writable<ICurrentFocusItem | undefined>(
  undefined
);

const seedSessionStore: IActiveSessionStore = {
  currentSessionId: undefined,
  focusItemsRecoveryFingerprint: null,
  isQuickStartOn: false,
  type: SessionType.COUNTUP,
  state: SessionState.NOT_STARTED,
  timeElapsed: 0,
  totalElapsed: 0,
  totalIdle: 0,
  totalExtended: 0,
  plannedDuration: 0,
  intervals: [
    {
      id: generateSimpleRandomId(),
      start: new Date().getTime(),
      duration: 0.0001,
      progress: 1,
      type: BlockType.FOCUS
    }
  ],
  currentIdle: 0,
  isSessionRunning: false,
  currentBlockId: "",
  currentFocusItem: undefined,
  isBreakReminderNotified: false,
  composition: {
    totalDuration: 60 * 60,
    focusDuration: 60 * 60,
    breakDuration: 0,
    breakReminder: 0,
    numberOfBreaks: 1,
    type: SessionCompositionType.COUNTUP,
    id: "slider",
    breakType: BreakCompositionType.REMINDER
  }
};

class ActiveSessionStore extends ObservableStore<IActiveSessionStore> {
  timer: any;
  idleTimer: any;
  isInitialized = false;
  private hasPresentedRunningSessionUi = false;
  private pendingFocusEdit?: {
    sessionId: IActiveSessionStore["currentSessionId"];
    result: Promise<boolean>;
  };
  private pendingFinish?: {
    sessionId: IActiveSessionStore["currentSessionId"];
    completion: Promise<IActiveSessionStore | undefined>;
  };
  private pendingStart?: Promise<boolean>;
  private pendingQuickStart?: {
    objectiveId: IRecordId;
    result: Promise<boolean | undefined>;
  };
  private signal = datafn.kv.signal<IActiveSessionStore>(
    Resource.pointSessionSnapshotv2,
    { defaultValue: { ...seedSessionStore } }
  );
  constructor() {
    super(Resource.pointSessionSnapshotv2, StoreDataType.KVO);
    this._set({ ...seedSessionStore });
    this.signal.subscribe((value) => {
      this.loader(value);
    });
  }
  propagateMessageToParent(n: IActiveSessionStore) {}

  protected persist(n: Partial<IActiveSessionStore> | undefined = undefined) {
    return datafn.kv.merge(
      Resource.pointSessionSnapshotv2,
      (n ?? this.get()) as Record<string, unknown>
    );
  }

  async modify(
    n: Partial<IActiveSessionStore>,
    params: {
      isPersist?: boolean;
      isDebouncedPersist?: boolean;
      isPreventCachingDefault?: boolean;
    } = {
      isPersist: true
    }
  ) {
    const current = this.get();
    const next = { ...current, ...n };
    this._set(next);
    if (params.isPreventCachingDefault) return;
    if (params.isDebouncedPersist) {
      return datafn.kv.merge(Resource.pointSessionSnapshotv2, n, {
        debounceMs: 3000
      });
    }
    if (params.isPersist) return this.persist(n);
  }

  private clearTimers() {
    clearInterval(this.timer);
    clearInterval(this.idleTimer);
  }

  shallowReset() {
    this.clearTimers();
    this.hasPresentedRunningSessionUi = false;
    fullScreen.hide(false);
    player.reset();
    scheduledNotifications.reset();
  }

  /**
   * Completely resets the session store
   * @returns brand new session store with seed values
   */
  reset() {
    logger.log("session store reset");
    this.shallowReset();
    currentFocusItem.set(undefined);
    modalEvent.hide(PointronEvent.SESSION_FINISHED);
    modalEvent.hide(PointronEvent.BREAK_REMINDER);
    let newSession: IActiveSessionStore = deepCopy(seedSessionStore);
    newSession.notes = undefined;
    newSession.composition.breakReminder =
      get(pointronPreferences)?.breakReminder;
    return newSession;
  }

  /**
   * Resume the session timer and sets everything related to timer including notifications, progress on interval bars, etc.
   * @param n current session store
   * @param options resume options - whether to persist or reset timer
   * @returns updated session store
   */
  private _resumeTimer(
    options: { isResetTimer?: boolean } = {
      isResetTimer: true
    }
  ) {
    let session = this.get();

    if (options.isResetTimer) {
      this.modify({ timeElapsed: 0 });
    }
    this.clearTimers();
    if (session.type === SessionType.PREDEFINED_INTERVALS) {
      this._restorePredefinedSessionState(session);
    }
    let isFirstRun = true;
    const tick = () => {
      session = this.get();
      const sessionStart =
        resolveSessionDate(session.start) ??
        resolveSessionDate(session.intervals?.[0]?.start);
      if (!sessionStart) return;
      const currentTime = new Date().getTime();
      const totalIdle = Number.isFinite(session.totalIdle)
        ? session.totalIdle
        : 0;
      const totalElapsed = Math.max(
        0,
        (currentTime - sessionStart.getTime()) / 1000 - totalIdle
      );
      const currentBlock = session.intervals.find(
        (x) => x.id == session.currentBlockId
      );
      const blockStart =
        resolveSessionNumber(currentBlock?.start) || sessionStart.getTime();
      const timeElapsed = Math.max(0, (currentTime - blockStart) / 1000);
      const timeRemainingToTakeBreak = refreshSessionNotifications(
        session,
        (isBreakReminderNotified) =>
          this.modify({ isBreakReminderNotified }, { isPersist: false })
      );
      if (isFirstRun) publishSessionNotifications();
      let sessionForProgress = session;
      let plannedDuration = session.plannedDuration;
      let end = session.end;
      if (
        session.type === SessionType.COUNTDOWN &&
        session.composition?.type == SessionCompositionType.TARGET_FOCUS &&
        currentBlock?.type === BlockType.BREAK
      ) {
        const intervals = session.intervals.map((interval) =>
          interval === currentBlock
            ? { ...interval, duration: timeElapsed }
            : interval
        );
        sessionForProgress = { ...session, intervals };
        plannedDuration = getTotalsFromComposition({
          intervals
        })?.duration;
        end = this.resolveEndTime({
          start: sessionStart,
          composition: session.composition,
          plannedDuration
        });
      }
      const { intervals, isContinueSession } = this._refreshIntervalsProgress(
        sessionForProgress,
        {
          timeElapsed,
          totalElapsed
        }
      );
      this.modify(
        {
          start: sessionStart,
          totalElapsed,
          timeElapsed,
          timeRemainingToTakeBreak,
          plannedDuration,
          intervals,
          end
        },
        { isPreventCachingDefault: true }
      );
      isFirstRun = false;
      if (isContinueSession) this._continueSession();
    };
    tick();
    if (this.get().isSessionRunning) {
      this.timer = setInterval(tick, 1000);
    }
  }

  /**
   * Restores the state of the session for predefined intervals case.
   *
   * 500 milliseconds is substracted to increase reliability in cases of the excution of this method delegated from {@link _continueSession} method.
   *
   * @param session
   * @returns
   */
  private _restorePredefinedSessionState(session: IActiveSessionStore) {
    let currentInterval: ISessionInterval | undefined = undefined;
    const sessionStart = resolveSessionDate(session.start);
    if (!sessionStart) return;
    const intervals = refreshPredefinedIntervalsStartTime(
      session.intervals,
      sessionStart
    );
    const now = new Date().getTime();
    const bufferTime = 500;

    intervals.some((interval, index) => {
      if (
        interval.start - bufferTime <= now &&
        index === intervals.length - 1
      ) {
        logger.log("interval is last");
        currentInterval = interval;
        return true;
      }
      if (
        interval.start - bufferTime <= now &&
        intervals[index + 1]?.start - bufferTime > now
      ) {
        logger.log({ interval, index, nextOne: intervals[index + 1] });
        currentInterval = interval;
        return true;
      }
    });
    logger.log({ currentInterval, now });
    if (!currentInterval) return;
    currentInterval = currentInterval as ISessionInterval;
    this.modify(
      {
        intervals,
        currentBlockId: currentInterval.id,
        state:
          currentInterval.type === BlockType.FOCUS
            ? SessionState.FOCUS_RUNNING
            : SessionState.BREAK_RUNNING
      },
      { isPersist: false }
    );
  }

  /**
   * Continues the next interval in case of pre defined intervals.
   *
   * Advances predefined intervals without replacing the active timer.
   */
  private async _continueSession() {
    let session = this.get();
    if (session.type !== SessionType.PREDEFINED_INTERVALS) return;
    if (session.state == SessionState.FOCUS_RUNNING) {
      appEvents.publish(PointronEvent.INTERVAL_ENDED);
    } else {
      appEvents.publish(PointronEvent.BREAK_ENDED);
      this.modify({ isBreakReminderNotified: false }, { isPersist: false });
    }
    this._restorePredefinedSessionState(session);
    this.modify({ timeElapsed: 0 }, { isPersist: false });
    refreshSessionNotifications(this.get(), (isBreakReminderNotified) =>
      this.modify({ isBreakReminderNotified }, { isPersist: false })
    );
    publishSessionNotifications();
    await this.persist();
  }

  /**
   * Calculates blocks and total duration of the session based on composition seelction.
   * @param n sessionStore
   * @returns blocks - updated sessionStore
   */
  onComposeComplete(isPersist: boolean = true) {
    const session = this.get();
    const composition = session.composition;
    if (!composition) return;
    let intervals: ISessionInterval[] = [];
    let sessionType = session.type;
    let plannedDuration = session.plannedDuration;
    if (composition && composition.type === SessionCompositionType.COUNTUP) {
      countup();
    } else if (
      composition &&
      composition.type != SessionCompositionType.SLIDER
    ) {
      if (
        (composition?.numberOfFocusRounds &&
          composition.numberOfFocusRounds > 100) ||
        (composition?.numberOfBreaks && composition.numberOfBreaks > 100)
      ) {
        toasts.trigger({
          message:
            "Too many rounds selected: " + composition.numberOfFocusRounds,
          type: AlertType.ERROR,
          id: generateSimpleRandomId(),
          callback: () => {
            composition.numberOfFocusRounds = 1;
            composition.numberOfBreaks = 1;
          }
        });
        return;
      }
      intervals = generateIntervalsFromComposition(composition, session.end);
      if (intervals.length > 1) sessionType = SessionType.PREDEFINED_INTERVALS;
      else if (intervals.length === 1) sessionType = SessionType.COUNTDOWN;
      plannedDuration = getTotalsFromComposition({
        intervals: intervals
      })?.duration;
    } else if (
      session.type === SessionType.COUNTDOWN &&
      session.plannedDuration
    ) {
      intervals = [
        {
          id: generateSimpleRandomId(),
          start: new Date().getTime(),
          duration: session.plannedDuration,
          progress: 0,
          type: BlockType.FOCUS
        }
      ];
    } else if (session.type === SessionType.COUNTUP) {
      countup();
    }
    if (!isValidArrayWithData(intervals)) {
      countup();
    }
    logger.log({
      context: "composeSession",
      blocks: intervals,
      sessionType,
      plannedDuration,
      currentBlockId: intervals[0].id
    });
    this.modify(
      {
        composition: deepCopy(composition),
        intervals: intervals,
        type: sessionType,
        plannedDuration,
        end: this.resolveEndTime({
          start: new Date(),
          composition,
          plannedDuration,
          end: session.end
        }),
        currentBlockId: intervals[0].id
      },
      { isPersist }
    );
    function countup() {
      intervals = [
        {
          id: generateSimpleRandomId(),
          start: new Date().getTime(),
          duration: 0.0001,
          progress: 1,
          type: BlockType.FOCUS
        }
      ];
      sessionType = SessionType.COUNTUP;
      plannedDuration = 0;
    }
  }

  /**
   * Resolves a stored session end timestamp.
   * Countup and target focus return undefined so the UI does not treat the
   * session as having a fixed end time.
   */
  resolveEndTime(n: {
    start: Date;
    composition: SessionComposition;
    plannedDuration: number;
    end?: Date;
  }) {
    if (!n.start) return;
    if (n.composition?.type == SessionCompositionType.END_TIME_FIXED) {
      return n.end;
    } else if (
      n.composition?.type == SessionCompositionType.TARGET_FOCUS ||
      n.composition?.type == SessionCompositionType.COUNTUP
    ) {
      return undefined;
    } else {
      return new Date(n.start.getTime() + n.plannedDuration * 1000);
    }
  }

  /**
   * @deprecated - not used anywhere
   * @param n
   * @returns
   */
  refreshSessionProgress(n: IActiveSessionStore) {
    if (n.type == SessionType.COUNTUP) return 100;
    if (!n.start || !n.end) return;
    return (
      (n.totalElapsed / ((n.end?.getTime() - n.start?.getTime()) / 1000)) * 100
    );
  }

  private _refreshIntervalsProgress(
    session: IActiveSessionStore,
    params: { timeElapsed: number; totalElapsed: number }
  ): {
    intervals: ISessionInterval[];
    isContinueSession: boolean;
  } {
    let isContinueSession = false;
    if (session.type == SessionType.COUNTUP) {
      const currentLastBar = session.intervals.at(-1);
      if (!currentLastBar)
        return { intervals: session.intervals, isContinueSession };
      const lastBar = {
        ...currentLastBar,
        duration: currentLastBar.start
          ? (new Date().getTime() - currentLastBar.start) / 1000
          : (currentLastBar.duration ?? 0) + params.timeElapsed
      };
      return {
        intervals: [...session.intervals.slice(0, -1), lastBar],
        isContinueSession
      };
    }
    let totalElapsedRemaining = +params.totalElapsed.toFixed(0);
    let newBars: Array<ISessionInterval> = [];
    session.intervals.forEach((bar) => {
      let barDuration = bar.duration ?? 0;
      let refreshedProgress = 0;
      if (barDuration == totalElapsedRemaining) {
        refreshedProgress = 1;
        totalElapsedRemaining = 0;
        if (bar.id === session.currentBlockId) {
          const currentBlockIndex = session.intervals.findIndex(
            (x) => x.id == session.currentBlockId
          );
          if (currentBlockIndex === session.intervals.length - 1) {
            this.prefinishSession();
          } else if (session.type === SessionType.PREDEFINED_INTERVALS) {
            isContinueSession = true;
          }
        }
      } else if (barDuration < totalElapsedRemaining) {
        refreshedProgress = 1;
        totalElapsedRemaining = totalElapsedRemaining - barDuration;
      } else {
        refreshedProgress =
          1 - (barDuration - totalElapsedRemaining) / barDuration;
        totalElapsedRemaining = 0;
      }
      newBars = [...newBars, { ...bar, progress: refreshedProgress }];
    });
    if (totalElapsedRemaining > 0) {
      this.prefinishSession();
    }
    return { intervals: newBars, isContinueSession };
  }

  /**
   * Resumes the session from break state to focus state.
   * @returns
   */
  private async _resumeSession() {
    let session = this.get();
    if (session.state === SessionState.FOCUS_RUNNING) return;
    let intervals: ISessionInterval[] = [];
    let newBlockId = generateSimpleRandomId();
    let currentBlockId = newBlockId;
    const currentBlockIndex = session.intervals.findIndex(
      (x) => x.id == session.currentBlockId
    );
    const currentBlock = session.intervals[currentBlockIndex];
    if (session.type == SessionType.COUNTUP) {
      intervals = [
        ...session.intervals,
        {
          id: newBlockId,
          start: new Date().getTime(),
          duration: 0,
          progress: 1,
          type: BlockType.FOCUS
        }
      ];
    } else if (session.state === SessionState.BREAK_RUNNING) {
      intervals = session.intervals.slice(0, currentBlockIndex);
      intervals = [
        ...intervals,
        {
          ...currentBlock,
          duration: session.timeElapsed,
          progress: 1,
          type: BlockType.BREAK
        }
      ];
      if (
        session.type === SessionType.COUNTDOWN &&
        session.composition?.type !== SessionCompositionType.TARGET_FOCUS
      ) {
        intervals = [
          ...intervals,
          {
            id: newBlockId,
            start: new Date().getTime(),
            duration: currentBlock.duration - session.timeElapsed,
            progress: 0,
            type: BlockType.FOCUS
          }
        ];
      }
      intervals = intervals.concat(
        session.intervals.slice(currentBlockIndex + 1)
      );
      if (
        session.type === SessionType.COUNTDOWN &&
        session.composition?.type === SessionCompositionType.TARGET_FOCUS
      ) {
        currentBlockId = session.intervals[currentBlockIndex + 1]?.id;
        intervals[currentBlockIndex + 1].start = new Date().getTime();
      }
    }
    this.modify(
      {
        intervals,
        currentBlockId,
        timeElapsed: 0,
        state: SessionState.FOCUS_RUNNING,
        isBreakReminderNotified: false
      },
      { isPersist: false }
    );
    this._resumeTimer({ isResetTimer: false });
    await this.persist();
    return true;
  }

  /** Queues the block save and any follow-on selection for the same session. */
  private async saveCurrentFocusEdit(
    edit: (
      focus: ICurrentFocusItem | undefined
    ) => Promise<{ clearFocus: boolean; afterSave?: () => Promise<void> } | false>,
    props: { isPersist?: boolean; isSessionFinish?: boolean } = {}
  ) {
    const sessionId = this.get().currentSessionId;
    const previous = this.pendingFocusEdit;
    const pending = Promise.resolve(previous?.result).then(async (saved) => {
      if (
        this.get().currentSessionId !== sessionId ||
        (saved === false && previous?.sessionId === sessionId)
      ) {
        return false;
      }
      const focus = get(currentFocusItem);
      const result = await edit(focus);
      if (!result || this.get().currentSessionId !== sessionId) return false;
      if (result.clearFocus && !(await this.clearEditedFocus(focus, sessionId, props))) {
        return false;
      }
      if (this.get().currentSessionId !== sessionId) return false;
      if (result.afterSave) await result.afterSave();
      return this.get().currentSessionId === sessionId;
    });
    this.pendingFocusEdit = { sessionId, result: pending };
    try {
      return await pending;
    } finally {
      if (this.pendingFocusEdit?.result === pending) {
        this.pendingFocusEdit = undefined;
      }
    }
  }

  /** Clears the selection after its snapshot write so an earlier snapshot cannot restore it mid-save. */
  private async clearEditedFocus(
    focus: ICurrentFocusItem | undefined,
    sessionId: IActiveSessionStore["currentSessionId"],
    props: { isPersist?: boolean; isSessionFinish?: boolean }
  ) {
    if (!focus) return false;
    const matchesFocus = (item: ICurrentFocusItem) =>
      item.start === focus.start && isSameResource(item.id, focus.id);
    const current = get(currentFocusItem);
    if (!current || !matchesFocus(current)) return false;
    const patch = {
      currentFocusItem: undefined,
      isQuickStartOn: props.isSessionFinish ? (this.get().isQuickStartOn ?? false) : false
    };
    if (props.isPersist) {
      await this.persist(patch);
      const savedFocus = get(currentFocusItem);
      if (
        this.get().currentSessionId !== sessionId ||
        (savedFocus && !matchesFocus(savedFocus))
      ) {
        return false;
      }
    }
    currentFocusItem.set(undefined);
    await this.modify(patch, { isPersist: false });
    return true;
  }

  private _stopCurrentFocusItem(
    props: {
      isPersist?: boolean;
      isSessionFinish?: boolean;
      resolveEnd?: () => number;
    } = {}
  ) {
    return this.saveCurrentFocusEdit(
      (focus) => this.saveFocusBlock(focus, props.resolveEnd?.() ?? Date.now()),
      props
    );
  }

  /** Saves the selection's elapsed block before the timer clears it. */
  private async saveFocusBlock(
    focus: ICurrentFocusItem | undefined,
    end: number
  ): Promise<{ clearFocus: boolean } | false> {
    if (!focus) return { clearFocus: false };
    const saved = await focusItemsStore.appendFocusBlock(focus.id, {
      start: focus.start,
      end: Math.max(focus.start, end)
    });
    return saved ? { clearFocus: true } : false;
  }

  /**
   * Closes the active session. A finished session's id is recorded on this
   * device before the reset snapshot is written, so a reload or another window
   * that still reads the finished snapshot does not reopen it. Resolves after
   * the reset writes for the snapshot and item list settle.
   */
  close(): Promise<IActiveSessionStore> {
    return this.closeSession({ isMarkClosed: true });
  }

  /**
   * Dismisses the modal and records the closed id before awaiting the reset
   * writes. Pass `isMarkClosed: false` when the session log was not saved, so
   * this device does not suppress the finished modal for that session.
   */
  private async closeSession(params: { isMarkClosed: boolean }) {
    logger.log({ context: "session store close" });
    const current = this.get();
    if (
      params.isMarkClosed &&
      (current.state === SessionState.FINISHED ||
        current.state === SessionState.PRE_FINISHED)
    )
      this.markSessionClosed(current.currentSessionId);
    const itemReset = focusItemsStore.reset(true);
    const session = this.reset();
    const sessionReset = this.modify(session);

    appEvents.publish(PointronEvent.SESSION_CLOSED);
    for (const result of await Promise.allSettled([itemReset, sessionReset])) {
      if (result.status === "rejected") {
        logger.error({ at: "closeSession", error: result.reason });
      }
    }
    return session;
  }

  async loader(savedSessionStore: IActiveSessionStore) {
    if (!savedSessionStore || typeof savedSessionStore !== "object") return;
    this.isInitialized = true;
    logger.log({ context: "session store loader", savedSessionStore });
    savedSessionStore = normalizeSavedSessionStore(savedSessionStore);
    if (
      savedSessionStore.currentSessionId &&
      savedSessionStore.isSessionRunning
    ) {
      const currentValue = this.get();
      modalEvent.hide(PointronEvent.SESSION_FINISHED);
      this.presentRunningSessionUi(savedSessionStore);
      this.modify(
        {
          ...savedSessionStore,
          timeElapsed: currentValue.timeElapsed,
          totalElapsed: currentValue.totalElapsed
        },
        { isPersist: false }
      );
      if (savedSessionStore.currentFocusItem) {
        currentFocusItem.set(savedSessionStore.currentFocusItem);
      }
      this._resumeTimer({
        isResetTimer: false
      });
    } else if (
      (savedSessionStore.state === SessionState.FINISHED ||
        savedSessionStore.state === SessionState.PRE_FINISHED) &&
      !this.isClosedSession(savedSessionStore)
    ) {
      this.shallowReset();
      if (savedSessionStore.state === SessionState.PRE_FINISHED) {
        currentFocusItem.set(savedSessionStore.currentFocusItem);
      }
      requireCommandHost().runAction(PointronEvent.SESSION_FINISHED);
      this.modify(savedSessionStore, { isPersist: false });
    } else {
      savedSessionStore = this.reset();
      this.modify(savedSessionStore, { isPersist: false });
    }
    this.propagateMessageToParent(savedSessionStore);
  }

  private markSessionClosed(sessionId: IRecordId | undefined) {
    if (!sessionId) return;
    uiState.setState(UIState.closedFocusSessionId, String(sessionId), {
      scope: UIStateScope.DAP
    });
  }

  private isClosedSession(session: IActiveSessionStore) {
    if (!session.currentSessionId) return false;
    return (
      uiState.getState(UIState.closedFocusSessionId, {
        scope: UIStateScope.DAP
      }) === String(session.currentSessionId)
    );
  }

  /**
   * Opens zen or the mini player for a restored running session once.
   */
  private presentRunningSessionUi(savedSessionStore: IActiveSessionStore) {
    if (this.hasPresentedRunningSessionUi) return;
    const isRestored =
      fullScreen.get()?.path === PointronAction.FULL_SCREEN_FOCUS ||
      fullScreen.restore();
    if (!isRestored) {
      if (savedSessionStore.isQuickStartOn) {
        player.showMini(PointronAction.FOCUS_PLAYER);
      } else {
        fullScreen.show(PointronAction.FULL_SCREEN_FOCUS);
      }
    }
    this.hasPresentedRunningSessionUi = true;
  }

  loadEmptyState() {
    logger.log({ context: "session store loadEmptyState" });
    this.modify(this.reset(), { isPersist: false });
    this.propagateMessageToParent(this.get());
  }

  /**
   * This is called when the session is auto finished without user interaction. This happens in cases of countdown or end time fixed sessions.
   *
   *Note:  This is used instead of finishSession directly as finishSession is causing unintented behavior when the app is left in the background or when the computer is in sleep state. In such cases, 100s of sessionLog entries are being created.
   */
  prefinishSession() {
    this.shallowReset();
    this.modify({
      state: SessionState.PRE_FINISHED,
      isSessionRunning: false
    });
    appEvents.publish(PointronEvent.SESSION_FINISHED);
  }

  private resolveEffectiveFinishEnd(end: number) {
    const session = this.get();
    const rawEnd = new Date(end);
    if (session.type === SessionType.COUNTUP) return rawEnd;
    const sessionEnd = resolveSessionDate(session.end);
    if (sessionEnd && rawEnd.getTime() > sessionEnd.getTime()) {
      return sessionEnd;
    }
    const sessionStart = resolveSessionDate(session.start);
    if (sessionStart && session.plannedDuration) {
      const plannedEnd = new Date(
        sessionStart.getTime() + session.plannedDuration * 1000
      );
      if (rawEnd.getTime() > plannedEnd.getTime()) return plannedEnd;
    }
    return rawEnd;
  }

  private resolveFinishedSession(end: Date): IActiveSessionStore {
    const session = this.get();
    const sessionStart = resolveSessionDate(session.start);
    const totalIdle = Number.isFinite(session.totalIdle)
      ? session.totalIdle
      : 0;
    const elapsed = sessionStart
      ? Math.max(0, (end.getTime() - sessionStart.getTime()) / 1000 - totalIdle)
      : session.totalElapsed;
    const intervals = this.resolveFinishedIntervals(session, end, elapsed);
    const currentBlock = intervals.find((x) => x.id === session.currentBlockId);
    const blockStart = resolveSessionNumber(currentBlock?.start);
    const timeElapsed = blockStart
      ? Math.max(0, (end.getTime() - blockStart) / 1000)
      : session.timeElapsed;
    return {
      ...session,
      end,
      intervals,
      totalElapsed: elapsed,
      timeElapsed,
      isSessionRunning: false,
      state: SessionState.FINISHED,
      currentFocusItem: undefined,
      isQuickStartOn: false
    };
  }

  private resolveFinishedIntervals(
    session: IActiveSessionStore,
    end: Date,
    totalElapsed: number
  ) {
    if (session.type === SessionType.COUNTUP) {
      const intervals = [...session.intervals];
      const lastBar = intervals.pop();
      if (!lastBar) return intervals;
      return [
        ...intervals,
        {
          ...lastBar,
          duration: lastBar.start
            ? Math.max(0, (end.getTime() - lastBar.start) / 1000)
            : lastBar.duration
        }
      ];
    }
    let remaining = Math.max(0, totalElapsed);
    return session.intervals.map((bar) => {
      const duration = bar.duration ?? 0;
      if (duration <= 0) return { ...bar, progress: bar.progress ?? 0 };
      if (remaining >= duration) {
        remaining = remaining - duration;
        return { ...bar, progress: 1 };
      }
      const progress = remaining / duration;
      remaining = 0;
      return { ...bar, progress };
    });
  }

  /** The first finish request controls completion and closing for that session. */
  async finishSession(params?: {
    isClose?: boolean;
    isQuickStartSwitch?: boolean;
  }) {
    const session = this.get();
    const sessionId = session.currentSessionId;
    const pending = this.pendingFinish;
    if (pending && pending.sessionId === sessionId) return pending.completion;

    const completion = this.completeSession(session, params);
    this.pendingFinish = { sessionId, completion };
    try {
      return await completion;
    } finally {
      if (this.pendingFinish?.completion === completion) {
        this.pendingFinish = undefined;
      }
    }
  }

  private async completeSession(
    session: IActiveSessionStore,
    params?: { isClose?: boolean; isQuickStartSwitch?: boolean }
  ) {
    let finishedSession: IActiveSessionStore | undefined;
    let isLogged = false;
    let finishedAt: Date | undefined;
    const saved = await this._stopCurrentFocusItem({
      isSessionFinish: true,
      resolveEnd: () => {
        finishedAt = this.resolveEffectiveFinishEnd(Date.now());
        return finishedAt.getTime();
      }
    });
    if (!saved || finishedAt === undefined) return;
    const end = finishedAt;
    if (!session.isQuickStartOn)
      fullPageLoadingScreen.show("Finishing session...");
    try {
      finishedSession = this.resolveFinishedSession(end);
      this.modify(finishedSession, { isPersist: false });
      await sessionStore.finishFocus({ end: end.getTime() });
      isLogged = true;
    } catch (err) {
      logger.error({ at: "finishSession", error: err });
    } finally {
      if (params?.isClose) {
        await this.closeSession({ isMarkClosed: isLogged });
      } else if (!params?.isQuickStartSwitch) {
        this.shallowReset();

        currentFocusItem.set(undefined);
        this.modify(
          finishedSession ?? {
            isSessionRunning: false,
            state: SessionState.FINISHED,
            currentFocusItem: undefined,
            isQuickStartOn: false
          }
        );
        appEvents.publish(PointronEvent.SESSION_FINISHED);
      }
      fullPageLoadingScreen.hide();
    }
    return finishedSession ?? session;
  }

  /** Saves the old focus block and installs the new selection in one queued edit. */
  async startTask(id: IRecordId) {
    const pending = this.pendingFinish;
    if (pending && pending.sessionId === this.get().currentSessionId) return;
    await this.saveCurrentFocusEdit(async (focus) => {
      const sessionId = this.get().currentSessionId;
      if (!(await focusItemsStore.canSelect(id))) return { clearFocus: false };
      if (this.get().currentSessionId !== sessionId) return false;
      const end = this.resolveEffectiveFinishEnd(Date.now()).getTime();
      const saved = await this.saveFocusBlock(focus, end);
      return saved && { ...saved, afterSave: () => this.selectFocusItem(id) };
    });
  }

  /** Persists the new selection before the next focus edit can begin. */
  private async selectFocusItem(id: IRecordId) {
    const { state } = this.get();
    if (state === SessionState.PRE_FINISHED) return;
    const newFocus = { start: Date.now(), id };
    currentFocusItem.set(newFocus);
    void this.modify({ currentFocusItem: newFocus }, { isPersist: false });
    if (state === SessionState.BREAK_RUNNING) await this._resumeSession();
    else await this.persist();
  }

  /** Stops the selection only after its active block is saved. */
  stopCurrentFocusItem() {
    return this._stopCurrentFocusItem({ isPersist: true });
  }

  /** Removes an item before clearing a selection affected by that removal. */
  removeFocusItem(id: IRecordId) {
    return this.saveCurrentFocusEdit(
      async (focus) => {
        const removed = await focusItemsStore.removeFocusItem(
          id,
          focus && { ...focus, end: Date.now() }
        );
        if (!removed) return false;
        return {
          clearFocus:
            removed.removedFocus || (!!focus && isSameResource(focus.id, id))
        };
      },
      { isPersist: true }
    );
  }

  resumeTimer(isResetTimer: boolean = true) {
    return this._resumeTimer({ isResetTimer });
  }

  async startBreak() {
    let session = this.get();
    if (session.state === SessionState.BREAK_RUNNING) return false;
    let intervals: ISessionInterval[] = [];
    let newBlockId = generateSimpleRandomId();
    if (session.type == SessionType.COUNTUP) {
      intervals = [
        ...session.intervals,
        {
          id: newBlockId,
          start: new Date().getTime(),
          duration: 0,
          progress: 1,
          type: BlockType.BREAK
        }
      ];
    } else if (
      session.type === SessionType.COUNTDOWN ||
      session.state === SessionState.FOCUS_RUNNING
    ) {
      intervals = resolveBlocksForCountdown();
    }

    this.modify({
      intervals,
      currentBlockId: newBlockId,
      state: SessionState.BREAK_RUNNING,
      isBreakReminderNotified: true
    });
    this._resumeTimer();
    return true;

    function resolveBlocksForCountdown() {
      let blocks: ISessionInterval[] = [];
      const currentBlockIndex = session.intervals.findIndex(
        (x) => x.id == session.currentBlockId
      );
      const currentBlock = session.intervals[currentBlockIndex];
      blocks = session.intervals.slice(0, currentBlockIndex);
      blocks = [
        ...blocks,
        {
          ...currentBlock,
          duration: session.timeElapsed,
          progress: 1,
          type: BlockType.FOCUS
        }
      ];
      if (
        session.type == SessionType.COUNTDOWN &&
        session.composition?.type == SessionCompositionType.TARGET_FOCUS
      ) {
        blocks = [
          ...blocks,
          {
            id: newBlockId,
            start: new Date().getTime(),
            duration: 0,
            progress: 0,
            type: BlockType.BREAK
          },
          {
            id: generateSimpleRandomId(),
            duration: currentBlock.duration - session.timeElapsed,
            progress: 0,
            start: new Date().getTime(),
            type: BlockType.FOCUS
          }
        ];
      } else {
        blocks = [
          ...blocks,
          {
            id: newBlockId,
            start: new Date().getTime(),
            duration: currentBlock.duration - session.timeElapsed,
            progress: 0,
            type: BlockType.BREAK
          }
        ];
      }
      let remainingBars = session.intervals.slice(currentBlockIndex + 1);
      blocks = blocks.concat(remainingBars);
      return blocks;
    }
  }

  async resumeSession() {
    await this._resumeSession();
  }

  clearIntervals() {
    this.clearTimers();
  }

  /**
   * @deprecated - extend session is not supported
   */
  async extendSession() {
    let extendDurationSetting = get(pointronPreferences).extendDuration * 60;
    let n = this.get();
    n.totalExtended = n.totalExtended + extendDurationSetting;
    n.plannedDuration = n.plannedDuration + extendDurationSetting;
    if (!n.plannedDuration || !n.start) return n;
    n.end = this.resolveEndTime({
      start: n.start,
      composition: n.composition,
      plannedDuration: n.plannedDuration,
      end: n.end
    });
    let currentLastBar = n.intervals.pop();
    if (currentLastBar) {
      let lastBar = {
        ...currentLastBar,
        duration: currentLastBar.duration + extendDurationSetting
      };
      n.intervals = [...n.intervals, lastBar];
    }
    this.modify(n, { isPersist: false });
    if (n.state === SessionState.TIME_IS_UP) {
      await this._resumeTimer({ isResetTimer: false });
    }
  }

  /** Starts the timer with the items left by all preceding list writes. */
  startSession(isQuickStart: boolean = false): Promise<boolean> {
    if (!isQuickStart && this.pendingQuickStart) {
      return this.pendingQuickStart.result.catch(() => undefined).then(() => {
        if (this.pendingQuickStart || this.get().state === SessionState.NOT_STARTED) {
          return this.startSession();
        }
        return false;
      });
    }
    if (this.pendingStart) return this.pendingStart;
    const { currentSessionId } = this.get();
    this.pendingStart = focusItemsStore
      .withStableItems(() => {
        const session = this.get();
        if (session.isSessionRunning || session.currentSessionId !== currentSessionId) return false;
        return this.startSessionWithItems(isQuickStart);
      })
      .finally(() => {
        this.pendingStart = undefined;
      });
    return this.pendingStart;
  }

  /** Binds the item list and adds a buffer for the first predefined-interval tally. */
  private async startSessionWithItems(isQuickStart: boolean) {
    const sessionId = generateResourceId(Resource.session);
    let focusItems: IFocusItemsStore;
    let focusItemsRecoveryFingerprint: string | null;
    do {
      focusItems = focusItemsStore.get();
      focusItemsRecoveryFingerprint = focusItems.sessionId
        ? await fingerprintFocusItems(sessionId, focusItems)
        : null;
    } while (focusItemsStore.get() !== focusItems);

    const advancedDraft = get(advancedCompositionDraft);
    if (!isQuickStart && advancedDraft) {
      this.modify(
        { composition: deepCopy(advancedDraft) },
        { isPersist: false }
      );
    }
    this.onComposeComplete(false);
    if (isQuickStart) player.showMini(PointronAction.FOCUS_PLAYER);
    else fullScreen.show(PointronAction.FULL_SCREEN_FOCUS);
    this.hasPresentedRunningSessionUi = true;
    if (get(pointronPreferences).isEnableAutoPiP) {
      player.togglePip(PointronAction.FOCUS_PLAYER);
    }

    if (!get(context).isEmbed && Notification.permission !== "granted") {
      Notification.requestPermission();
    }
    let currentFocus = get(currentFocusItem);
    if (!isQuickStart && focusItems.items.length > 0) {
      const item = focusItems.items.find(
        (x) => !x.tasks || x.tasks.length === 0
      );
      if (item) {
        currentFocus = {
          id: item.id,
          start: new Date().getTime() + 1
        };
        currentFocusItem.set(currentFocus);
      }
    }
    const saveItems = focusItemsStore.bindSession(sessionId);
    this.modify(
      {
        currentSessionId: sessionId,
        focusItemsRecoveryFingerprint,
        isSessionRunning: true,
        start: new Date(),
        timeElapsed: 0,
        state: SessionState.FOCUS_RUNNING,
        isBreakReminderNotified: false,
        currentFocusItem: currentFocus
      },
      { isPersist: false }
    );
    this._resumeTimer({ isResetTimer: false });
    try {
      await Promise.all([saveItems, this.persist(undefined)]);
    } catch (error) {
      logger.error({ at: "saveStartedSession", error });
    }
    return true;
  }

  isCurrentFocusItem(id: IRecordId, currentFocusItemParam?: ICurrentFocusItem) {
    if (!this.get().isSessionRunning) return false;
    const currentFocus = currentFocusItemParam ?? get(currentFocusItem);
    if (!currentFocus) return false;
    const resourceTypeOfCurrentFocus = determineResourceType(currentFocus.id);
    const resourceTypeOfItem = determineResourceType(id);
    if (
      resourceTypeOfCurrentFocus === Resource.objective ||
      resourceTypeOfItem === Resource.task
    ) {
      return isSameResource(id, currentFocus);
    } else if (resourceTypeOfCurrentFocus === Resource.task) {
      const correspondingObjective = get(focusItemsStore).items.find((x) =>
        x.tasks?.some(resourceInList(currentFocus))
      );
      if (correspondingObjective) {
        return isSameResource(correspondingObjective.id, id);
      }
      return false;
    }
  }

  async focusObjective(objectiveId: IRecordId) {
    if (this.isCurrentFocusItem(objectiveId)) return;
    const session = this.get();
    if (session.isSessionRunning && !session.isQuickStartOn) {
      if (await focusItemsStore.addObjective(objectiveId)) {
        await this.startTask(objectiveId);
      }
    } else {
      await this.quickStart(objectiveId);
    }
  }

  async focusTask(taskId: IRecordId, objectiveId?: IRecordId) {
    if (this.isCurrentFocusItem(taskId)) return;
    try {
      if (!(await focusItemsStore.addTask(taskId, objectiveId))) return;
    } catch (err) {
      logger.error({ at: "focusTask", error: err });
      if (!focusItemsStore.get().items.some(resourceInList(taskId))) return;
    }
    const session = this.get();
    if (!session.isSessionRunning) {
      await this.startSession();
    }
    await this.startTask(taskId);
  }

  /** Queues the full Quick Focus switch and shares consecutive requests for the same objective. */
  quickStart(objectiveId: IRecordId) {
    const previous = this.pendingQuickStart;
    if (previous && isSameResource(previous.objectiveId, objectiveId)) {
      return previous.result;
    }
    const result = Promise.resolve(previous?.result)
      .catch(() => undefined)
      .then(() => this.switchQuickFocus(objectiveId))
      .finally(() => {
        if (this.pendingQuickStart?.result === result) {
          this.pendingQuickStart = undefined;
        }
      });
    this.pendingQuickStart = { objectiveId, result };
    return result;
  }

  /** Finishes the previous session, stages the objective and saves the new session. */
  private async switchQuickFocus(objectiveId: IRecordId) {
    if (this.pendingStart) await this.pendingStart;
    const session = this.get();
    if (
      (session.isSessionRunning || session.state === SessionState.PRE_FINISHED) &&
      !(await this.finishSession({ isQuickStartSwitch: true }))
    ) return;
    const n = this.reset();
    void this.modify(n, { isPersist: false });
    void focusItemsStore.reset();
    try {
      if (!(await focusItemsStore.addObjective(objectiveId))) {
        await this.persist();
        return;
      }
      let composition = {
        type: SessionCompositionType.COUNTUP,
        totalDuration: 0,
        focusDuration: 0,
        breakDuration: 0,
        numberOfBreaks: 0,
        breakReminder: get(pointronPreferences)?.breakReminder ?? 0,
        id: "slider",
        breakType: BreakCompositionType.REMINDER
      };
      const newFocus = { start: new Date().getTime(), id: objectiveId };
      currentFocusItem.set(newFocus);
      this.modify(
        {
          ...n,
          composition,
          type: SessionType.COUNTUP,
          end: undefined,
          plannedDuration: 0,
          isQuickStartOn: true,
          currentFocusItem: newFocus
        },
        { isPersist: false }
      );
      return this.startSession(true);
    } catch (err) {
      logger.error({ at: "quickStart", error: err });
    }
  }

  /** Selects the composition only after successfully staging the preset's items. */
  onPresetSelection(preset: SessionComposition) {
    const requested = this.get();
    const canApply = () => {
      const current = this.get();
      return current.currentSessionId === requested.currentSessionId &&
        current.isSessionRunning === requested.isSessionRunning;
    };
    const applyPreset = () => {
      this.modify({ composition: deepCopy(preset) }, { isPersist: false });
      this.onComposeComplete();
      advancedCompositionDraft.set(deepCopy(preset));
    };
    if (preset.objectives?.length) {
      return focusItemsStore.resetToPresetObjectives(preset.objectives, canApply, applyPreset);
    }
    return focusItemsStore.withStableItems(() => {
      if (!canApply()) return false;
      applyPreset();
      return true;
    });
  }

  async resetComposition() {
    const composition = {
      id: generateSimpleRandomId(),
      type: SessionCompositionType.COUNTUP,
      focusDuration: 0,
      numberOfBreaks: 0,
      breakDuration: 5 * 60,
      totalDuration: 60 * 60,
      breakReminder: 60 * 60,
      breakType: BreakCompositionType.REMINDER
    };
    await this.modify({ composition, end: undefined }, { isPersist: false });
    this.onComposeComplete(false);
  }

  async saveCurrentCompositionAsPreset(params: {
    objectives: IRecordId[];
    name: string;
    composition?: SessionComposition;
  }) {
    let n = this.get();
    const composition = params.composition ?? n.composition;
    if (!composition) return;
    const result = await pointronPreferences.addPreset({
      ...deepCopy(composition),
      name: params.name,
      id: generateSimpleRandomId(),
      objectives: params.objectives
    });
    toasts.success("Preset saved successfully");
    return result;
  }

  /**
   * @deprecated - slider duration setting is deprecated
   * @param duration
   */
  async onSliderDurationChange(duration: number) {
    let n = this.get();
    if (duration === 0) {
      n.type = SessionType.COUNTUP;
      n.plannedDuration = 0;
    } else {
      n.plannedDuration = duration;
      n.type = SessionType.COUNTDOWN;
    }
    n.composition = {
      ...seedSessionStore.composition,
      type: SessionCompositionType.SLIDER,
      totalDuration: duration,
      focusDuration: duration
    };

    this.onComposeComplete();
  }

  async saveNotes() {
    this.persist({ notes: this.get().notes });
  }

  /**
   * Resolves the current focus item data.
   * @param item
   * @returns
   */
  async resolveCurrentFocusItemData(
    params: {
      item?: ICurrentFocusItem;
      isReturnObjectiveIfTask?: boolean;
    } = {}
  ) {
    let item = params.item;
    if (!item) item = get(currentFocusItem);
    if (!item) return;
    const resourceType = determineResourceType(item.id);
    if (resourceType === Resource.objective) {
      const objective = await datafn.objective.query({
        select: ["*", "children.*", "tasks.*"],
        filters: {
          id: item.id.toString()
        }
      });
      return objective.data?.[0];
    } else if (resourceType === Resource.task) {
      const task = await datafn.task.query({
        select: ["*", "objective.*"],
        filters: {
          id: item.id.toString()
        }
      });
      return task.data?.[0];
    }
  }
}

export const activeSession = new ActiveSessionStore();

export const lastActiveObjectiveIdForEditing = writable<IRecordId | undefined>(
  undefined
);

export const focusItemsStore = new FocusItemsStore(
  (id) => lastActiveObjectiveIdForEditing.set(id),
  () => {
    const session = activeSession.get();
    if (session.isSessionRunning || session.state === SessionState.PRE_FINISHED) {
      return session.currentSessionId;
    }
  },
  () => activeSession.get().focusItemsRecoveryFingerprint
);

function addToRecentFocusItems(logs: ISessionLogCapture[]) {
  const newEntries = logs
    .filter((x) => x.objectiveId && !x.taskId)
    .map((log) => ({
      id: log.objectiveId,
      startUnix: log.startUnix
    }));
  const newVal = [
    ...newEntries,
    ...(uiState.getState(UIState.recentFocusItems) ?? [])
  ]
    .filter(removeDuplicatesFilter)
    .slice(0, 15);
  uiState.setState(UIState.recentFocusItems, newVal);
  focusItemsStore.refreshRecents(newVal);
}

async function finishFocus(params?: { end?: number }) {
  const activeSessionVal = activeSession.get();
  const focusItemStore = focusItemsStore.get();
  const { session, logs, allItems } = buildSessionCompletion(
    activeSessionVal,
    focusItemStore,
    params
  );
  const sessionResult = await datafn.session.mutate([
    {
      operation: "insert",
      id: session.id,
      record: session,
      context: PointronAction.FINISH_FOCUS_SESSION
    },
    {
      operation: "relate",
      id: session.id,
      relations: {
        items: createSessionItemRelationRefs(allItems)
      },
      context: PointronAction.FINISH_FOCUS_SESSION
    }
  ]);
  assertDatafnMutationSucceeded(sessionResult);
  const logResult = await datafn.sessionLog.mutate(
    logs.map((record) => ({
      operation: "insert",
      id: record.id,
      record: {
        ...record,
        objectiveId: record.objectiveId ?? "",
        sessionId: record.sessionId ?? "",
        taskId: record.taskId ?? ""
      },
      context: PointronAction.FINISH_FOCUS_SESSION
    }))
  );
  assertDatafnMutationSucceeded(logResult);
  addToRecentFocusItems(logs);
}

export const sessionStore = {
  addToRecentFocusItems,
  finishFocus
};
