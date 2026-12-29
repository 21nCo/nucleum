import { isDatafnE2eeEnvelope, kvId } from '@datafn/core';
import { structuredResult, type McpFnToolDefinition } from '@mcpfn/core';
import { DatafnExecutorError } from '@datafn/server';
import { resolveSessionDate } from '@nucleum/schema/focus-session';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { Resource } from '@nucleum/schema/resource.enum';
import type { InterfaceApiServices } from '../../api/router.js';
import { ApiProblem } from '../../api/problem.js';
import { FOCUS_SESSION_KV_KEYS } from '../../datafn/app-scopes.js';
import type { SyncContext } from '../../datafn/server.js';
import { readAnnotations, SCOPES_METADATA, toolResult, type CurrentFocusSession, type McpCaller } from './shared.js';

/** The composition type the Focus app stores for a "Target duration" timer. */
const TARGET_FOCUS_COMPOSITION = 'Focus target';

/** The block type the Focus app stores for a break. */
const BREAK_BLOCK = 0;

type TimerType = CurrentFocusSession['type'];

interface RunningSnapshot {
  id: string;
  type: TimerType;
  startedAt: Date;
  /** The planned length in seconds, or null for an open-ended timer. */
  duration: number | null;
}

/** Reads the running session, or null when none is running or its time is over. */
export async function readCurrentFocusSession(
  request: Request,
  services: Pick<InterfaceApiServices, 'getSyncServer'>,
  context?: SyncContext
): Promise<CurrentFocusSession | null> {
  const [storedSnapshot, storedItems] = await queryFocusKv(request, services, context);
  const snapshot = kvValue(storedSnapshot);
  if (snapshot == null) return null;
  if (isDatafnE2eeEnvelope(snapshot)) throw encryptedSnapshot();
  if (!isRecord(snapshot)) throw invalidSnapshot();
  const session = runningSnapshot(snapshot);
  if (session === null) return null;
  const deadline = sessionDeadline(snapshot, session);
  if (deadline !== undefined && deadline <= Date.now()) return null;
  return {
    id: session.id,
    type: session.type,
    startedAt: session.startedAt.toISOString(),
    plannedDurationSeconds: session.duration,
    focusItemIds: activeFocusItemIds(kvValue(storedItems), session.id)
  };
}

/** Queries the two focus keys using the same DataFn policy for both credentials. */
async function queryFocusKv(
  request: Request,
  services: Pick<InterfaceApiServices, 'getSyncServer'>,
  context?: SyncContext
): Promise<unknown[]> {
  const server = await services.getSyncServer();
  const queries = FOCUS_SESSION_KV_KEYS.map((key) => ({
    resource: Resource.kv,
    version: 1,
    filters: { id: { eq: kvId(key) } },
    select: ['id', 'value']
  }));
  if (context?.authorizeQuery) {
    const { authorizeQuery } = context;
    const authorization: { failure?: { cause: unknown } } = {};
    try {
      const result = await server.executor.query(queries, {
        ...context,
        authorizeQuery: async () => {
          try {
            return await authorizeQuery();
          } catch (error) {
            authorization.failure = { cause: error };
            return false;
          }
        }
      });
      if (Array.isArray(result) && result.length === queries.length) return result;
    } catch (error) {
      if (authorization.failure) throw authorization.failure.cause;
      if (!(error instanceof DatafnExecutorError)) throw error;
      const retryAfterMs = isRecord(error.details) ? error.details.retryAfterMs : undefined;
      throw unavailableSession({
        status: error.status,
        ...(typeof retryAfterMs === 'number' ? { retryAfter: String(Math.ceil(retryAfterMs / 1000)) } : {})
      });
    }
    throw unavailableSession();
  }
  const response = await server.router.handle(new Request(new URL('/datafn/query', request.url), {
    method: 'POST',
    headers: {
      authorization: request.headers.get('authorization') ?? '',
      'content-type': 'application/json'
    },
    signal: request.signal,
    body: JSON.stringify(queries)
  }));
  const envelope: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    throw unavailableSession({ status: response.status, ...(retryAfter ? { retryAfter } : {}) });
  }
  if (!isRecord(envelope) || envelope.ok !== true || !Array.isArray(envelope.result) ||
    envelope.result.length !== FOCUS_SESSION_KV_KEYS.length) {
    throw unavailableSession();
  }
  return envelope.result;
}

/** Validates the saved fields of a running session, or returns null when none is running. */
function runningSnapshot(snapshot: Record<string, unknown>): RunningSnapshot | null {
  const { currentSessionId: id, isSessionRunning, start, type, plannedDuration } = snapshot;
  if (isSessionRunning != null && typeof isSessionRunning !== 'boolean') throw invalidSnapshot();
  if (isSessionRunning !== true || id == null || id === '') return null;
  const startedAt = resolveSessionDate(start);
  if (typeof id !== 'string' || !startedAt || !isTimerType(type)) throw invalidSnapshot();
  if (type === 'COUNTUP') return { id, type, startedAt, duration: null };
  const duration = usableSeconds(storedNumber(plannedDuration));
  if (duration === undefined) throw invalidSnapshot();
  return { id, type, startedAt, duration };
}

function isTimerType(value: unknown): value is TimerType {
  return value === 'COUNTDOWN' || value === 'COUNTUP' || value === 'PREDEFINED_INTERVALS';
}

/**
 * When a timer that stops at a fixed time is over, in epoch milliseconds. The app
 * clears the running flag only while it is open, so a timer can outlive this.
 * Open-ended timers have no deadline, and neither has a target-focus countdown
 * while a break is running, because the break extends it until the user resumes.
 * Any other target-focus timer, and any timer with scheduled breaks, is over once
 * its saved intervals plus idle time have passed. Ending a break early shortens its
 * interval but not the saved `end` or planned length, so those are used only when
 * the intervals are unusable. The app saves no `end` for target-focus timers, and
 * KV merges keep the `end` of an earlier session, so these fall back to the planned
 * length instead.
 * A deadline that is not a finite number, from an unreadable saved `end` or a length
 * that overflows, makes the snapshot invalid. A missing `end` means no deadline.
 */
function sessionDeadline(
  { end, totalIdle, composition, intervals, currentBlockId }: Record<string, unknown>,
  { type, startedAt, duration }: RunningSnapshot
): number | undefined {
  if (type === 'COUNTUP') return;
  const isTargetFocus = isRecord(composition) && composition.type === TARGET_FOCUS_COMPOSITION;
  const isTargetCountdown = type === 'COUNTDOWN' && isTargetFocus;
  if (isTargetCountdown && isBreakRunning(intervals, currentBlockId)) return;
  const plannedSeconds = isTargetFocus ? duration : null;
  const seconds = type === 'PREDEFINED_INTERVALS' || isTargetCountdown
    ? intervalSeconds(intervals) ?? plannedSeconds
    : null;
  if (seconds === null && end == null) return;
  const deadline = seconds === null
    ? resolveSessionDate(end)?.getTime() ?? Number.NaN
    : startedAt.getTime() + (seconds + idleSeconds(totalIdle)) * 1000;
  if (!Number.isFinite(deadline)) throw invalidSnapshot();
  return deadline;
}

function idleSeconds(totalIdle: unknown): number {
  const idle = storedNumber(totalIdle);
  return typeof idle === 'number' && Number.isFinite(idle) ? idle : 0;
}

/** Whether the block the timer is on is a break, as the app decides it. */
function isBreakRunning(intervals: unknown, currentBlockId: unknown): boolean {
  return Array.isArray(intervals) && intervals.some((interval) =>
    isRecord(interval) && interval.id === currentBlockId && interval.type === BREAK_BLOCK);
}

/** Adds up the saved interval lengths, or returns undefined when any is unusable. */
function intervalSeconds(intervals: unknown): number | undefined {
  if (!Array.isArray(intervals) || intervals.length === 0) return;
  let total = 0;
  for (const interval of intervals) {
    const seconds = isRecord(interval) ? usableSeconds(storedNumber(interval.duration)) : undefined;
    if (seconds === undefined) return;
    total += seconds;
  }
  return total;
}

function usableSeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Reads a number the app may have stored as text. */
function storedNumber(value: unknown): unknown {
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
}

function kvValue(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.data) || result.data.length > 1) throw invalidSnapshot();
  const [row] = result.data;
  if (row === undefined) return undefined;
  if (!isRecord(row) || !Object.hasOwn(row, 'value')) throw invalidSnapshot();
  return row.value;
}

/** The ids of the stored focus items, or null when the list is not the session's. */
export function activeFocusItemIds(value: unknown, sessionId: string): string[] | null {
  if (!isRecord(value) || value.sessionId !== sessionId) return null;
  if (value.items === undefined) return [];
  if (!Array.isArray(value.items)) throw invalidSnapshot();
  return value.items.map((item: unknown) => {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) throw invalidSnapshot();
    return item.id;
  });
}

/** Whether a stored value is a plain object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unavailableSession(details?: { status: number; retryAfter?: string }) {
  return {
    code: 'focus_session_unavailable',
    message: 'Unable to read the focus session.',
    ...(details ? { details } : {})
  };
}

function invalidSnapshot() {
  return { code: 'invalid_focus_session', message: 'The stored focus session is invalid.' };
}

function encryptedSnapshot() {
  return { code: 'end_to_end_encrypted', message: 'The focus session is end-to-end encrypted.' };
}

/** The read-only focus tool on Pointron and Nucleum. */
export function currentFocusSessionTool(app: Exclude<InterfaceApp, 'memotron'>): McpFnToolDefinition<McpCaller> {
  return {
    name: 'current_focus_session',
    title: 'Get the current focus session',
    description: 'Returns the running session with its id, timer type, start time, planned duration in seconds, and active focus item ids. focusItemIds is null when the stored items cannot be tied to the running session. The planned duration is null for an open-ended timer. Returns { session: null } when no session is running.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readAnnotations,
    metadata: { [SCOPES_METADATA]: [interfaceContract[app].scopes.read] },
    handler: async (_args, caller) => {
      try {
        return structuredResult({ session: await caller.readFocusSession() });
      } catch (error) {
        if (error instanceof ApiProblem) return toolResult(error.toResponse());
        throw error;
      }
    }
  };
}
