import {
  refreshSessionNotifications,
  publishSessionNotifications
} from "./notifications/session-notifications";
import { buildSessionCompletion } from "./session-completion";
import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
import { Resource } from "@nucleum/datafn/resource.enum";
import { AccessMode } from "@nucleum/datafn/resource.type";
import {
  type IActiveSessionStore,
  type IFocusItemsStore,
  type ISessionInterval,
  type SessionFinishResult,
  BlockType,
  type ICurrentFocusItem
} from "@nucleum/features/focus/session.type";
import {
  generateIntervalsFromComposition,
  getTotalsFromComposition,
  refreshPredefinedIntervalsStartTime
} from "@nucleum/features/focus/composition.utils";
import { get, readonly, writable } from "svelte/store";
import { SessionState } from "@nucleum/features/focus/sessionState.enum";
import {
  beginFocusWrite,
  watchFocusRead,
  type FocusWrite,
  pointronPreferences,
  seedLocalPreferences
} from "@nucleum/features/focus/preferences.store";
import {
  SessionCompositionType,
  type SessionComposition,
  BreakCompositionType
} from "@nucleum/features/focus/sessionComposition.type";
import modalEvent, {
  fullScreen,
  player
} from "@nucleum/shell/overlays/modal.store";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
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
import {
  resolveSessionDate,
  resolveSessionNumber,
  normalizeSavedSessionStore
} from "@nucleum/features/focus/session-snapshot";
import { FocusItemsStore } from "@nucleum/features/focus/session-items.store";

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
  private hasEditedAccountDraftReminder = false;
  private readonly accountResetDraft = writable<{
    composition: SessionComposition;
    startInConfig?: boolean;
  } | undefined>();
  /** Changes when a mounted editor must reload the account's draft. */
  readonly compositionReset = readonly(this.accountResetDraft);
  private finishing?: Promise<unknown>;
  private signal = datafn.kv.signal<IActiveSessionStore>(
    Resource.pointSessionSnapshotv2,
    { defaultValue: { ...seedSessionStore } }
  );
  constructor() {
    super(Resource.pointSessionSnapshotv2, StoreDataType.KVO);
    this._set({ ...seedSessionStore });
    watchFocusRead(Resource.pointSessionSnapshotv2, this.signal, (value) => {
      this.loader(value);
    });
    pointronPreferences.subscribe(({ breakReminder }) => {
      if (this.isInitialized) this.applyAccountDraftReminder(breakReminder);
    });
  }
  propagateMessageToParent(n: IActiveSessionStore) {}

  protected persist(
    patch?: Partial<IActiveSessionStore>,
    debounceMs?: number
  ) {
    return datafn.kv.merge(
      Resource.pointSessionSnapshotv2,
      (patch ?? this.get()) as Record<string, unknown>,
      debounceMs ? { debounceMs } : undefined
    );
  }

  async modify(
    n: Partial<IActiveSessionStore>,
    params: {
      isPersist?: boolean;
      isDebouncedPersist?: boolean;
      isPreventCachingDefault?: boolean;
    } = { isPersist: true },
    write?: FocusWrite
  ) {
    const isPersist = !params.isPreventCachingDefault &&
      (params.isDebouncedPersist || params.isPersist);
    if (isPersist && !(write ?? beginFocusWrite())) return;
    this._set({ ...this.get(), ...n });
    if (isPersist) return this.persist(n, params.isDebouncedPersist ? 3000 : undefined);
  }

  private clearTimers() {
    clearInterval(this.timer);
    clearInterval(this.idleTimer);
  }

  shallowReset(isAccountReset = false) {
    this.clearTimers();
    this.hasPresentedRunningSessionUi = false;
    if (isAccountReset) this.hideAccountFocusOverlay();
    else fullScreen.hide(false);
    player.reset();
    scheduledNotifications.reset();
  }

  /** Removes the outgoing Focus overlay without changing the foreground page. */
  private hideAccountFocusOverlay() {
    const params =
      typeof window === "undefined"
        ? undefined
        : new URLSearchParams(window.location.search);
    const overlay = params?.get(AccessMode.OVERLAY);
    const focus = PointronAction.FULL_SCREEN_FOCUS;
    const isTracked = fullScreen.get().path === focus;
    if ((overlay && overlay !== focus) || params?.has(AccessMode.PAGE)) {
      if (isTracked) fullScreen.set({ path: undefined });
      if (overlay === focus) navigation.toggleSearchParam([AccessMode.OVERLAY]);
    } else if (isTracked) {
      fullScreen.hide(false);
    } else if (overlay === focus) {
      navigation.toggleSearchParam([AccessMode.OVERLAY, AppSearchParam.MAX]);
    }
  }

  private resetSessionUi(isAccountReset = false) {
    this.shallowReset(isAccountReset);
    modalEvent.hide(PointronEvent.SESSION_FINISHED);
    modalEvent.hide(PointronEvent.BREAK_REMINDER);
  }

  /** Applies the settled reminder when the account draft's reminder is untouched. */
  private applyAccountDraftReminder(breakReminder: number) {
    const reset = get(this.accountResetDraft);
    const sharedDraft = get(advancedCompositionDraft);
    const session = this.get();
    const draft = sharedDraft ?? session.composition;
    if (
      !reset ||
      this.hasEditedAccountDraftReminder ||
      session.isSessionRunning ||
      draft.id !== reset.composition.id ||
      draft.breakReminder !== reset.composition.breakReminder ||
      draft.breakReminder === breakReminder
    ) return;
    const composition = { ...draft, breakReminder };
    this.modify({ composition }, { isPersist: false });
    if (sharedDraft) advancedCompositionDraft.set(composition);
    this.accountResetDraft.set({
      composition,
      startInConfig:
        reset.startInConfig || (!!sharedDraft && draft !== reset.composition)
    });
  }

  /** Opens the editor with the session draft, retaining an account reset in progress. */
  initializeCompositionEditor() {
    const composition = this.get().composition;
    const resetDraft = get(this.accountResetDraft)?.composition;
    const sharedDraft = get(advancedCompositionDraft);
    if (sharedDraft && sharedDraft === resetDraft) return;
    advancedCompositionDraft.set(
      composition === resetDraft ? composition : deepCopy(composition)
    );
  }

  /**
   * Completely resets the session store
   * @returns brand new session store with seed values
   */
  reset(isAccountReset = false) {
    logger.log("session store reset");
    this.resetSessionUi(isAccountReset);
    let newSession: IActiveSessionStore = deepCopy(seedSessionStore);
    newSession.notes = undefined;
    newSession.pendingCompletion = undefined;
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
    },
    write?: FocusWrite
  ) {
    let session = this.get();

    if (options.isResetTimer) {
      this.modify({ timeElapsed: 0 }, undefined, write);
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
    if (!beginFocusWrite(false)) return;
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
  onComposeComplete(isPersist: boolean = true, write?: FocusWrite) {
    if (isPersist) {
      write ??= beginFocusWrite();
      if (!write) return;
    }
    const session = this.get();
    const composition = session.composition;
    if (!composition) return;
    const resetDraft = get(this.accountResetDraft)?.composition;
    if (
      resetDraft?.id === composition.id &&
      resetDraft.breakReminder !== composition.breakReminder
    ) {
      this.hasEditedAccountDraftReminder = true;
    }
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
      { isPersist },
      write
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
  private async _resumeSession(write: FocusWrite) {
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
    this.modify({
      intervals,
      currentBlockId,
      state: SessionState.FOCUS_RUNNING,
      isBreakReminderNotified: false
    }, undefined, write);
    this._resumeTimer(undefined, write);
    return true;
  }

  /**
   *
   * Note: Not modifying `isQuickStartOn` state for finish session context as this is triggering refresh on QuickStart component and thus `isFinishingState` state on quick start thumbnail is being replaced which is not desirable.
   * @param props
   * @returns
   */
  private async _stopCurrentFocusItem(
    write: FocusWrite,
    props: { isPersist?: boolean; isSessionFinish?: boolean; end?: number } = {}
  ) {
    let session = this.get();
    let currentFocus = get(currentFocusItem);
    if (!currentFocus) return;
    let end = props?.end ?? new Date().getTime();
    await focusItemsStore.appendFocusBlock(currentFocus.id, {
      start: currentFocus.start,
      end
    }, write);
    if (!write()) return;
    currentFocusItem.set(undefined);
    return this.modify(
      {
        currentFocusItem: undefined,
        isQuickStartOn: props?.isSessionFinish ? session.isQuickStartOn : false
      },
      {
        isPersist: props.isPersist
      },
      write
    );
  }

  /**
   * Closes the active session. A finished session's id is recorded on this
   * device before the reset snapshot is written, so a reload or another window
   * that still reads the finished snapshot does not reopen it.
   */
  async close() {
    const write = beginFocusWrite();
    if (!write) return;
    return this.closeSession({ isMarkClosed: true }, write);
  }

  /**
   * Runs synchronously, so the modal is dismissed and the closed id is
   * recorded before the caller continues. Pass `isMarkClosed: false` when the
   * session log was not saved, so this device does not suppress the finished
   * modal for that session.
   */
  private closeSession(params: { isMarkClosed: boolean }, write: FocusWrite) {
    logger.log({ context: "session store close" });
    const current = this.get();
    if (
      params.isMarkClosed &&
      (current.state === SessionState.FINISHED ||
        current.state === SessionState.PRE_FINISHED)
    )
      this.markSessionClosed(current.currentSessionId);
    focusItemsStore.reset(true, write);
    let session = this.reset();
    if (current.pendingCompletion) session.pendingCompletion = null;
    this.modify(session, undefined, write);

    appEvents.publish(PointronEvent.SESSION_CLOSED);
    return session;
  }

  /** Restores a session or drops account state while the first read is pending. */
  async loader(savedSessionStore: IActiveSessionStore | undefined) {
    if (savedSessionStore === undefined) {
      this.isInitialized = false;
      this.hasEditedAccountDraftReminder = false;
      if (this.get().currentSessionId || this.hasPresentedRunningSessionUi) {
        this.resetSessionUi(true);
      } else {
        this.clearTimers();
      }
      const emptySession = deepCopy(seedSessionStore);
      emptySession.composition.breakReminder = seedLocalPreferences.breakReminder;
      this._set(emptySession);
      currentFocusItem.set(undefined);
      const previousDraft = get(advancedCompositionDraft);
      advancedCompositionDraft.set(
        previousDraft ? emptySession.composition : undefined
      );
      this.accountResetDraft.set({ composition: emptySession.composition });
      modalEvent.hide(PointronAction.COMPOSE_BY_END_TIME_MODAL);
      modalEvent.hide(PointronAction.COMPOSE_TIME_MODAL);
      return;
    }
    if (!savedSessionStore || typeof savedSessionStore !== "object") return;
    const isFirstReadAfterReset =
      !this.isInitialized && get(this.accountResetDraft) !== undefined;
    this.isInitialized = true;
    logger.log({ context: "session store loader", savedSessionStore });
    savedSessionStore = normalizeSavedSessionStore(savedSessionStore);
    if (
      savedSessionStore.currentSessionId &&
      savedSessionStore.isSessionRunning
    ) {
      const currentValue = this.get();
      modalEvent.hide(PointronEvent.SESSION_FINISHED);
      this.accountResetDraft.set(undefined);
      if (isFirstReadAfterReset) advancedCompositionDraft.set(undefined);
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
      this.accountResetDraft.set(undefined);
      this.shallowReset(isFirstReadAfterReset);
      requireCommandHost().runAction(PointronEvent.SESSION_FINISHED);
      this.modify(savedSessionStore, { isPersist: false });
    } else {
      const { composition, end } = this.get();
      const draft = get(advancedCompositionDraft) ?? composition;
      const isFixedEndDraft =
        isFirstReadAfterReset && draft.type === SessionCompositionType.END_TIME_FIXED;
      savedSessionStore = this.reset(isFirstReadAfterReset);
      if (isFirstReadAfterReset) savedSessionStore.composition = draft;
      if (isFixedEndDraft) savedSessionStore.end = end;
      this.modify(savedSessionStore, { isPersist: false });
      this.applyAccountDraftReminder(get(pointronPreferences).breakReminder);
      if (isFixedEndDraft) this.onComposeComplete(false);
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
    const write = beginFocusWrite(false);
    if (!write) return;
    this.shallowReset();
    this.modify({
      state: SessionState.PRE_FINISHED,
      isSessionRunning: false
    }, undefined, write);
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

  /** Finishes the session. Quick Focus waits until every running finish ended. */
  finishSession(params?: Parameters<typeof this.runFinish>[0], write = beginFocusWrite()) {
    if (!write) return Promise.resolve(undefined);
    const finish = this.runFinish(params, write);
    this.finishing = Promise.allSettled([this.finishing, finish]);
    return finish;
  }

  private async runFinish(params: {
    isClose?: boolean;
    isQuickStartSwitch?: boolean;
  } | undefined, write: FocusWrite) {
    let session = this.get();
    let currentFocus = get(currentFocusItem);
    let finishedSession: IActiveSessionStore | undefined;
    let isLogged = false;
    if (!session.isQuickStartOn)
      fullPageLoadingScreen.show("Finishing session...");
    try {
      const now = new Date().getTime();
      const end = this.resolveEffectiveFinishEnd(now);
      const isRunOut =
        params?.isClose && session.state === SessionState.PRE_FINISHED;
      if (currentFocus && !isRunOut)
        await this._stopCurrentFocusItem(write, {
          isSessionFinish: true,
          end: end.getTime()
        });

      if (!write()) return;
      finishedSession = this.resolveFinishedSession(end);
      const result = isRunOut
        ? this.resolveRunOutResult(finishedSession, end.getTime())
        : undefined;
      if (result) finishedSession.pendingCompletion = result;
      this.modify(finishedSession, { isPersist: false });
      if (result) {
        currentFocusItem.set(undefined);
        const stored = await this.persist({
          ...session,
          pendingCompletion: result
        });
        if (stored?.ok === false)
          logger.error({ at: "storeFinishResult", error: stored.error });
      }
      if (!write()) return;
      await sessionStore.finishFocus({ end: end.getTime(), result }, write);
      isLogged = true;
    } catch (err) {
      logger.error({ at: "finishSession", error: err });
    } finally {
      if (write() && params?.isClose) {
        this.closeSession({ isMarkClosed: isLogged }, write);
      } else if (write() && !params?.isQuickStartSwitch) {
        this.shallowReset();

        currentFocusItem.set(undefined);
        this.modify(
          finishedSession ?? {
            isSessionRunning: false,
            state: SessionState.FINISHED,
            currentFocusItem: undefined,
            isQuickStartOn: false
          },
          undefined,
          write
        );
        appEvents.publish(PointronEvent.SESSION_FINISHED);
      }
      fullPageLoadingScreen.hide();
    }
    return finishedSession ?? session;
  }

  /**
   * Returns the result that the first Done of this session stored, or works it
   * out once from the finished session and its items.
   */
  private resolveRunOutResult(
    finished: IActiveSessionStore,
    end: number
  ): SessionFinishResult {
    const stored = finished.pendingCompletion;
    if (stored && stored.session.id === finished.currentSessionId)
      return stored;
    const selected = get(currentFocusItem);
    const focusItems = focusItemsStore.get();
    const items = focusItems.items.map((item) =>
      selected && isSameResource(item.id, selected.id)
        ? {
            ...item,
            blocks: [...(item.blocks ?? []), { start: selected.start, end }]
          }
        : item
    );
    const result = buildFinishResult(finished, { ...focusItems, items }, end);
    const mutationIds = {
      session: generateSimpleRandomId(),
      items: generateSimpleRandomId(),
      logs: result.logs.map(generateSimpleRandomId)
    };
    return deepCopy({ ...result, mutationIds });
  }

  async startTask(id: IRecordId, write = beginFocusWrite()) {
    if (!write) return;
    let session = this.get();
    let currentFocus = get(currentFocusItem);
    if (currentFocus) await this._stopCurrentFocusItem(write);
    if (!write()) return;
    const newFocus = { start: new Date().getTime(), id };
    currentFocusItem.set(newFocus);
    this.modify(
      { currentFocusItem: newFocus },
      { isPersist: session.state != SessionState.BREAK_RUNNING },
      write
    );
    if (session.state === SessionState.BREAK_RUNNING) {
      await this._resumeSession(write);
    }
  }

  async stopCurrentFocusItem() {
    const write = beginFocusWrite();
    if (write) await this._stopCurrentFocusItem(write, { isPersist: true });
  }

  resumeTimer(isResetTimer: boolean = true) {
    const write = isResetTimer ? beginFocusWrite() : undefined;
    if (isResetTimer && !write) return;
    return this._resumeTimer({ isResetTimer }, write);
  }

  async startBreak() {
    const write = beginFocusWrite();
    if (!write) return false;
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
    }, undefined, write);
    this._resumeTimer(undefined, write);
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
    const write = beginFocusWrite();
    if (write) await this._resumeSession(write);
  }

  clearIntervals() {
    this.clearTimers();
  }

  /**
   * @deprecated - extend session is not supported
   */
  async extendSession() {
    if (!beginFocusWrite()) return;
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

  /**
   *
   * 1 ms buffer is added to currentFocus start to avoid task time calculation issue for predefined interval sessions. (The first item is not being shown with time incremented)
   *
   * @param isQuickStart
   * @returns
   */
  async startSession(isQuickStart = false, write = beginFocusWrite()) {
    if (!write) return false;
    this.accountResetDraft.set(undefined);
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
    const sessionId = generateResourceId(Resource.session);
    let currentFocus = get(currentFocusItem);
    let focusItems = focusItemsStore.get();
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
    this.modify(
      {
        currentSessionId: sessionId,
        isSessionRunning: true,
        start: new Date(),
        state: SessionState.FOCUS_RUNNING,
        isBreakReminderNotified: false,
        currentFocusItem: currentFocus
      },
      { isPersist: false }
    );
    this._resumeTimer(undefined, write);
    await this.persist();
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
    const write = beginFocusWrite();
    if (!write || this.isCurrentFocusItem(objectiveId)) return;
    const session = this.get();
    if (session.isSessionRunning && !session.isQuickStartOn) {
      await focusItemsStore.addObjective(objectiveId, write);
      if (write()) await this.startTask(objectiveId, write);
    } else {
      await this.quickStart(objectiveId, write);
    }
  }

  async focusTask(taskId: IRecordId, objectiveId?: IRecordId) {
    const write = beginFocusWrite();
    if (!write || this.isCurrentFocusItem(taskId)) return;
    try {
      await focusItemsStore.addTask(taskId, objectiveId, write);
    } catch (err) {
      logger.error({ at: "focusTask", error: err });
    }
    if (!write()) return;
    if (!this.get().isSessionRunning) await this.startSession(false, write);
    if (write()) await this.startTask(taskId, write);
  }

  /** Starts a quick start session for a given objective. */
  async quickStart(objectiveId: IRecordId, write = beginFocusWrite()) {
    if (!write) return false;
    let finishing: Promise<unknown> | undefined;
    while (finishing !== this.finishing) {
      finishing = this.finishing;
      await finishing;
    }
    if (!write()) return;
    if (this.get().isSessionRunning)
      await this.finishSession({ isQuickStartSwitch: true }, write);
    if (!write()) return;
    let n = this.reset();
    focusItemsStore.reset();
    try {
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
      await focusItemsStore.addObjective(objectiveId, write);
      if (write()) return this.startSession(true, write);
    } catch (err) {
      logger.error({ at: "quickStart", error: err });
    }
  }

  async onPresetSelection(preset: SessionComposition) {
    const write = beginFocusWrite();
    if (!write) return false;
    const composition = deepCopy(preset);
    advancedCompositionDraft.set(composition);
    this.modify({ composition }, { isPersist: false });
    this.onComposeComplete(true, write);
    if (preset.objectives?.length) {
      await focusItemsStore.resetToPresetObjectives(preset.objectives, write);
    }
    return write();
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
    const write = beginFocusWrite();
    if (!write) return;
    const composition = params.composition ?? this.get().composition;
    if (!composition) return;
    const result = await pointronPreferences.addPreset({
      ...deepCopy(composition),
      name: params.name,
      id: generateSimpleRandomId(),
      objectives: params.objectives
    }, write);
    if (result?.ok && write()) toasts.success("Preset saved successfully");
    return result;
  }

  /**
   * @deprecated - slider duration setting is deprecated
   * @param duration
   */
  async onSliderDurationChange(duration: number) {
    const write = beginFocusWrite();
    if (!write) return;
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

    this.onComposeComplete(true, write);
  }

  async saveNotes() {
    if (!beginFocusWrite()) return;
    return this.persist({ notes: this.get().notes });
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

export const focusItemsStore = new FocusItemsStore((id) =>
  lastActiveObjectiveIdForEditing.set(id)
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

/** Works out the records and item relations that finishing a session writes. */
function buildFinishResult(
  activeSessionVal: IActiveSessionStore,
  focusItemStore: IFocusItemsStore,
  end?: number
): SessionFinishResult {
  const { session, logs, allItems } = buildSessionCompletion(
    activeSessionVal,
    focusItemStore,
    { end }
  );
  return { session, logs, items: createSessionItemRelationRefs(allItems) };
}

/** Lets the service recognise a repeated write; without an id it stays unmarked. */
function repeatable(mutationId?: string) {
  return mutationId ? { clientId: "focus-finish", mutationId } : {};
}

async function finishFocus(
  params?: { end?: number; result?: SessionFinishResult },
  write = beginFocusWrite()
) {
  if (!write) return;
  const { session, logs, items, mutationIds }: SessionFinishResult =
    params?.result ??
    buildFinishResult(activeSession.get(), focusItemsStore.get(), params?.end);
  const sessionResult = await datafn.session.mutate([
    {
      operation: "insert",
      id: session.id,
      record: session,
      context: PointronAction.FINISH_FOCUS_SESSION,
      ...repeatable(mutationIds?.session)
    },
    {
      operation: "relate",
      id: session.id,
      relations: {
        items
      },
      context: PointronAction.FINISH_FOCUS_SESSION,
      ...repeatable(mutationIds?.items)
    }
  ]);
  assertDatafnMutationSucceeded(sessionResult);
  if (!write()) return;
  const logResult = await datafn.sessionLog.mutate(
    logs.map((record, index) => ({
      operation: "insert",
      id: record.id,
      record: {
        ...record,
        objectiveId: record.objectiveId ?? "",
        sessionId: record.sessionId ?? "",
        taskId: record.taskId ?? ""
      },
      context: PointronAction.FINISH_FOCUS_SESSION,
      ...repeatable(mutationIds?.logs[index])
    }))
  );
  assertDatafnMutationSucceeded(logResult);
  if (write()) addToRecentFocusItems(logs);
}

export const sessionStore = {
  addToRecentFocusItems,
  finishFocus
};
