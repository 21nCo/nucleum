import { isDatafnE2eeEnvelope, kvId } from '@datafn/core';
import { structuredResult, type McpFnToolDefinition } from '@mcpfn/core';
import { resolveSessionDate } from '@nucleum/schema/focus-session';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { Resource } from '@nucleum/schema/resource.enum';
import type { InterfaceApiServices } from '../../api/router.js';
import { FOCUS_SESSION_KV_KEYS } from '../../datafn/app-scopes.js';
import { readAnnotations, SCOPES_METADATA, type CurrentFocusSession, type McpCaller } from './shared.js';

/** The composition type the Focus app stores for a "Target duration" timer. */
const TARGET_FOCUS_COMPOSITION = 'Focus target';

/** Reads only the two focus KV keys through DataFn's authenticated HTTP handler. */
export async function readCurrentFocusSession(
  request: Request,
  services: Pick<InterfaceApiServices, 'getSyncServer'>
): Promise<CurrentFocusSession | null> {
  const server = await services.getSyncServer();
  const response = await server.router.handle(new Request(new URL('/datafn/query', request.url), {
    method: 'POST',
    headers: {
      authorization: request.headers.get('authorization') ?? '',
      'content-type': 'application/json'
    },
    signal: request.signal,
    body: JSON.stringify(FOCUS_SESSION_KV_KEYS.map((key) => ({
      resource: Resource.kv,
      version: 1,
      filters: { id: { eq: kvId(key) } },
      select: ['id', 'value']
    })))
  }));
  const envelope: unknown = await response.json().catch(() => null);
  const unavailable = { code: 'focus_session_unavailable', message: 'Unable to read the focus session.' };
  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    throw { ...unavailable, details: { status: response.status, ...(retryAfter ? { retryAfter } : {}) } };
  }
  if (!isRecord(envelope) || envelope.ok !== true || !Array.isArray(envelope.result) ||
    envelope.result.length !== FOCUS_SESSION_KV_KEYS.length) {
    throw unavailable;
  }
  const snapshot = kvValue(envelope.result[0]);
  if (snapshot == null) return null;
  if (isDatafnE2eeEnvelope(snapshot)) throw encryptedSnapshot();
  if (!isRecord(snapshot)) throw invalidSnapshot();
  const { currentSessionId: id, isSessionRunning, start, end, type, plannedDuration, composition } = snapshot;
  if (isSessionRunning != null && typeof isSessionRunning !== 'boolean') throw invalidSnapshot();
  if (isSessionRunning !== true || id == null || id === '') return null;
  if (typeof id !== 'string') throw invalidSnapshot();
  const isTargetFocus = isRecord(composition) && composition.type === TARGET_FOCUS_COMPOSITION;
  if (type !== 'COUNTUP' && !isTargetFocus && hasPassed(end)) return null;
  const focusItems = kvValue(envelope.result[1]);
  if (isDatafnE2eeEnvelope(focusItems)) throw encryptedSnapshot();
  const startedAt = resolveSessionDate(start);
  const duration = type === 'COUNTUP' ? null : typeof plannedDuration === 'string' && plannedDuration.trim() !== ''
    ? Number(plannedDuration)
    : plannedDuration;
  if (!startedAt ||
    (type !== 'COUNTDOWN' && type !== 'COUNTUP' && type !== 'PREDEFINED_INTERVALS') ||
    (duration !== null && (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0)) ||
    (type !== 'COUNTUP' && duration === null)) {
    throw invalidSnapshot();
  }
  return {
    id,
    type,
    startedAt: startedAt.toISOString(),
    plannedDurationSeconds: duration,
    focusItemIds: activeFocusItemIds(focusItems, id)
  };
}

/**
 * Whether a stored deadline is over. The app clears the running flag only while
 * it is open, so a timer that stops at a fixed time can outlive its deadline.
 * Open-ended and target-focus timers save no deadline of their own. KV merges
 * keep the `end` of an earlier session for them, so callers must ignore it.
 */
function hasPassed(end: unknown): boolean {
  const deadline = resolveSessionDate(end);
  return deadline !== undefined && deadline.getTime() <= Date.now();
}

function kvValue(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.data) || result.data.length > 1) throw invalidSnapshot();
  const [row] = result.data;
  if (row === undefined) return undefined;
  if (!isRecord(row) || !Object.hasOwn(row, 'value')) throw invalidSnapshot();
  return row.value;
}

function activeFocusItemIds(value: unknown, sessionId: string): string[] | null {
  if (!isRecord(value) || value.sessionId !== sessionId) return null;
  if (value.items === undefined) return [];
  if (!Array.isArray(value.items)) throw invalidSnapshot();
  return value.items.map((item: unknown) => {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) throw invalidSnapshot();
    return item.id;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
    handler: async (_args, caller) => structuredResult({ session: await caller.readFocusSession() })
  };
}
