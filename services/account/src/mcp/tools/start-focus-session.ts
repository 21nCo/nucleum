import { isDatafnE2eeEnvelope } from '@datafn/core';
import type { McpFnObjectSchema, McpFnToolDefinition } from '@mcpfn/core';
import { resolveSessionDate } from '@nucleum/schema/focus-session';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { Resource } from '@nucleum/schema/resource.enum';
import { ApiProblem, validationProblem } from '../../api/problem.js';
import type { KvUpdate } from '../../api/router.js';
import { FOCUS_SESSION_KV_KEYS } from '../../datafn/app-scopes.js';
import { activeFocusItemIds, isRecord } from './current-focus-session.js';
import {
  IDEMPOTENCY_ARGUMENT,
  SCOPES_METADATA,
  idempotencySchema,
  toolResult,
  type CurrentFocusSession,
  type McpCaller
} from './shared.js';

const MIN_DURATION_SECONDS = 60;
const MAX_DURATION_SECONDS = 86_400;

/** The Focus app's `SessionState` values a start reads or writes. */
const SESSION_STATE = { notStarted: 0, focusRunning: 1, finished: 7, preFinished: 8 } as const;

/** The block type the Focus app stores for focus time. */
const FOCUS_BLOCK = 1;

/** The Focus app's seed composition, which a start without breaks keeps but for its type and length. */
const SEED_COMPOSITION = {
  totalDuration: 3_600,
  focusDuration: 3_600,
  breakDuration: 0,
  numberOfBreaks: 1,
  id: 'slider',
  breakType: 'Reminder'
};

type StoredValue = Record<string, unknown>;

/** What `startFocusSession` starts. */
export interface StartFocusSessionInput {
  /** The countdown's length in whole seconds; without it the session is open-ended. */
  durationSeconds?: number;
  idempotencyKey?: string;
}

/** Replaces KV values as the caller: `updateKv` bound to the app, its services and the request. */
export type KvUpdater = (update: KvUpdate) => Promise<Response>;

/**
 * Starts a focus session as the Focus app's Start does: the snapshot the app
 * reads as running, and the item list bound to the session's id. Answers 201
 * with `{ session }`, a 409 `focus_session_running` problem when a session is
 * running or not saved yet, or a 422 `validation_failed` problem for a length
 * it refuses.
 */
export async function startFocusSession(update: KvUpdater, input: StartFocusSessionInput): Promise<Response> {
  const { durationSeconds, idempotencyKey } = input;
  if (durationSeconds !== undefined && !(Number.isInteger(durationSeconds) &&
    durationSeconds >= MIN_DURATION_SECONDS && durationSeconds <= MAX_DURATION_SECONDS)) {
    return validationProblem([{
      pointer: '/durationSeconds',
      detail: `durationSeconds must be a whole number from ${MIN_DURATION_SECONDS} to ${MAX_DURATION_SECONDS}.`
    }]).toResponse();
  }
  return update({
    operation: 'start_focus_session',
    resource: Resource.session,
    body: durationSeconds === undefined ? {} : { durationSeconds },
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    keys: FOCUS_SESSION_KV_KEYS,
    plan: ([snapshot, items], id) => {
      const stored = storedValue(snapshot);
      refuseUnsavedSession(stored);
      if (stored.currentSessionId === id) {
        throw new ApiProblem(409, 'idempotency_conflict', 'The session this key started is over; use a new key to start another.');
      }
      const isFinished = stored.state === SESSION_STATE.finished;
      const list = startingItems(storedValue(items), id, isFinished);
      return [startingSnapshot(isFinished ? {} : stored, list, { id, durationSeconds, now: new Date() }), list];
    },
    answer: ([snapshot, items], id) => {
      const session = startedSession(snapshot, items, id);
      return session?.plannedDurationSeconds === (durationSeconds ?? null) ? { session } : null;
    }
  });
}

/** A stored KV value as an object, empty when nothing usable is stored. */
function storedValue(value: unknown): StoredValue {
  if (isDatafnE2eeEnvelope(value)) {
    throw new ApiProblem(409, 'end_to_end_encrypted', 'The focus session is end-to-end encrypted.');
  }
  return isRecord(value) ? value : {};
}

/**
 * Refuses a start that would replace a session the app has not saved: one
 * still marked running, also after its time is over, or one whose time ran
 * out while the app was open and which waits for the user to finish it.
 */
function refuseUnsavedSession({ isSessionRunning, currentSessionId, state }: StoredValue): void {
  if ((isSessionRunning && currentSessionId) || state === SESSION_STATE.preFinished) {
    throw new ApiProblem(409, 'focus_session_running',
      'A focus session is already running, or its time is over and it is not saved yet. Finish it in the app before starting another.');
  }
}

/**
 * The item list of a new session: the one the user prepared, or an empty one
 * after a finished session, whose items the app clears when it closes it.
 * Refuses a list whose items `current_focus_session` could not read back.
 */
function startingItems(stored: StoredValue, sessionId: string, isFinished: boolean): StoredValue {
  const { items, removedItems } = isFinished ? { items: [], removedItems: [] } : stored;
  const list = { ...stored, items: items ?? [], removedItems: removedItems ?? [], sessionId };
  if (!Array.isArray(list.items) || !list.items.every((item: unknown) => isRecord(item) && typeof item.id === 'string' && item.id !== '')) {
    throw new ApiProblem(409, 'invalid_focus_session', 'The stored focus item list is invalid.');
  }
  return list;
}

/**
 * The snapshot the app writes when a session starts: `startSession` of
 * `client/features/focus/session.store.ts` for a countdown or an open-ended
 * timer without scheduled breaks. Drops what belongs to an earlier session,
 * its notes included: the app takes notes only while a session runs, and a KV
 * merge keeps them when the app closes it.
 *
 * Writes `notes`, `end` and `currentFocusItem` as empty where the app leaves
 * them out: an app that still shows a finished session lays this snapshot over
 * it and keeps every key the snapshot lacks. The app sets its current item only
 * from an object, so an empty one has an empty id.
 */
function startingSnapshot(
  stored: StoredValue,
  list: StoredValue,
  { id, durationSeconds, now }: { id: string; durationSeconds?: number; now: Date }
): StoredValue {
  const { timeRemainingToTakeBreak: _remaining, ...prepared } = stored;
  const isCountdown = durationSeconds !== undefined;
  const start = now.getTime();
  const blockId = crypto.randomUUID();
  const focusItemId = firstFocusItemId(list.items);
  const breakReminder = isRecord(stored.composition) ? stored.composition.breakReminder : undefined;
  return {
    ...prepared,
    currentSessionId: id,
    isQuickStartOn: false,
    type: isCountdown ? 'COUNTDOWN' : 'COUNTUP',
    state: SESSION_STATE.focusRunning,
    start: now.toISOString(),
    end: isCountdown ? new Date(start + durationSeconds * 1000).toISOString() : null,
    notes: { blocks: [] },
    timeElapsed: 0,
    totalElapsed: 0,
    totalIdle: 0,
    totalExtended: 0,
    currentIdle: 0,
    plannedDuration: durationSeconds ?? 0,
    intervals: [{
      id: blockId,
      start,
      duration: durationSeconds ?? 0,
      progress: isCountdown ? 0 : 1,
      type: FOCUS_BLOCK
    }],
    currentBlockId: blockId,
    isSessionRunning: true,
    isBreakReminderNotified: false,
    currentFocusItem: focusItemId === undefined ? { id: '', start: 0 } : { id: focusItemId, start: start + 1 },
    ...(typeof breakReminder === 'number' && breakReminder > 0 ? { timeRemainingToTakeBreak: breakReminder } : {}),
    composition: {
      ...SEED_COMPOSITION,
      ...(isCountdown ? { type: 'Total duration', totalDuration: durationSeconds } : { type: 'Countup' }),
      ...(typeof breakReminder === 'number' ? { breakReminder } : {})
    }
  };
}

/** The item the app starts on: the first one without tasks of its own. */
function firstFocusItemId(items: unknown): unknown {
  if (!Array.isArray(items)) return undefined;
  const first: unknown = items.find((item: unknown) =>
    isRecord(item) && !(Array.isArray(item.tasks) && item.tasks.length > 0));
  return isRecord(first) ? first.id : undefined;
}

/**
 * The session the stored values hold under `id`, or null when they hold another
 * or none. A closed session's id stays in the idle snapshot, which proves no start.
 */
function startedSession(snapshot: unknown, items: unknown, id: string): CurrentFocusSession | null {
  if (!isRecord(snapshot) || snapshot.currentSessionId !== id || snapshot.state === SESSION_STATE.notStarted) return null;
  const startedAt = resolveSessionDate(snapshot.start);
  if (!startedAt || (snapshot.type !== 'COUNTDOWN' && snapshot.type !== 'COUNTUP')) return null;
  return {
    id,
    type: snapshot.type,
    startedAt: startedAt.toISOString(),
    plannedDurationSeconds: snapshot.type === 'COUNTUP' ? null : Number(snapshot.plannedDuration),
    focusItemIds: activeFocusItemIds(items, id)
  };
}

/**
 * The `start_focus_session` tool on Pointron and Nucleum. Answers the session
 * in the shape of `current_focus_session`; a repeat with the same
 * `idempotencyKey` returns the first answer without writing again.
 */
export function startFocusSessionTool(app: Exclude<InterfaceApp, 'memotron'>): McpFnToolDefinition<McpCaller> {
  const { scopes } = interfaceContract[app];
  return {
    name: 'start_focus_session',
    title: 'Start a focus session',
    description:
      'Starts a focus session, as Start in the app does: a countdown of `durationSeconds`, or an open-ended timer ' +
      'without it, on the focus items already listed in the app. Returns `{ session }` in the shape of ' +
      '`current_focus_session`. Fails with `focus_session_running` and changes nothing while a session is running, ' +
      'or when its time is over but it is not saved in the app yet. ' +
      `Requires ${scopes.write}${app === 'nucleum' ? '' : ' (or nucleum)'}. ` +
      `Pass \`${IDEMPOTENCY_ARGUMENT}\` to make retries safe: a repeat returns the first result, also after the session ended; ` +
      'use `current_focus_session` for the current one.',
    inputSchema: {
      type: 'object',
      properties: {
        durationSeconds: {
          type: 'integer',
          minimum: MIN_DURATION_SECONDS,
          maximum: MAX_DURATION_SECONDS,
          description: 'The countdown\'s length in seconds. Leave it out for an open-ended session.'
        },
        [IDEMPOTENCY_ARGUMENT]: idempotencySchema
      },
      additionalProperties: false
    } as McpFnObjectSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    metadata: { [SCOPES_METADATA]: [scopes.read, scopes.write] },
    handler: async (args, caller) => toolResult(await startFocusSession((update) => caller.updateKv(update), {
      ...(typeof args.durationSeconds === 'number' ? { durationSeconds: args.durationSeconds } : {}),
      ...(typeof args[IDEMPOTENCY_ARGUMENT] === 'string' ? { idempotencyKey: args[IDEMPOTENCY_ARGUMENT] } : {})
    }))
  };
}
