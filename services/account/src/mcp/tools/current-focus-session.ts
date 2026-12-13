import { isDatafnE2eeEnvelope, kvId } from '@datafn/core';
import { structuredResult, type McpFnToolDefinition } from '@mcpfn/core';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { Resource } from '@nucleum/schema/resource.enum';
import type { InterfaceApiServices } from '../../api/router.js';
import { readAnnotations, SCOPES_METADATA, type McpCaller } from './shared.js';

/** The persisted details of the running timer, with duration in seconds. */
export interface CurrentFocusSession {
  id: string;
  type: 'COUNTDOWN' | 'COUNTUP' | 'PREDEFINED_INTERVALS';
  startedAt: string;
  plannedDurationSeconds: number | null;
  focusItemIds: string[];
}

/** Reads only the two focus KV keys through DataFn's authenticated HTTP handler. */
export async function readCurrentFocusSession(
  tokenRequest: Request,
  services: Pick<InterfaceApiServices, 'getSyncServer'>
): Promise<CurrentFocusSession | null> {
  const server = await services.getSyncServer();
  const response = await server.router.handle(new Request(new URL('/datafn/query', tokenRequest.url), {
    method: 'POST',
    headers: {
      authorization: tokenRequest.headers.get('authorization') ?? '',
      'content-type': 'application/json'
    },
    signal: tokenRequest.signal,
    body: JSON.stringify([Resource.pointSessionSnapshotv2, Resource.sessionFocusItems].map((key) => ({
      resource: Resource.kv,
      version: 1,
      filters: { id: { eq: kvId(key) } },
      select: ['id', 'value']
    })))
  }));
  const envelope: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(envelope) || envelope.ok !== true || !Array.isArray(envelope.result) ||
    envelope.result.length !== 2) {
    throw { code: 'focus_session_unavailable', message: 'Unable to read the focus session.' };
  }
  const [snapshot, focusItems] = envelope.result.map(kvValue);
  if (snapshot == null || (isRecord(snapshot) && snapshot.isSessionRunning === false)) return null;
  if (isDatafnE2eeEnvelope(snapshot) || isDatafnE2eeEnvelope(focusItems)) {
    throw { code: 'end_to_end_encrypted', message: 'The focus session is end-to-end encrypted.' };
  }
  if (!isRecord(snapshot) || snapshot.isSessionRunning !== true) throw invalidSnapshot();
  const { currentSessionId: id, start, type, plannedDuration } = snapshot;
  const startedAt = new Date(typeof start === 'string' || typeof start === 'number' ? start : Number.NaN);
  const duration = type === 'COUNTUP' ? null : plannedDuration;
  if (typeof id !== 'string' || id.length === 0 || !Number.isFinite(startedAt.getTime()) ||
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
    focusItemIds: activeFocusItemIds(focusItems)
  };
}

function kvValue(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.data) || result.data.length > 1) throw invalidSnapshot();
  const [row] = result.data;
  if (row === undefined) return undefined;
  if (!isRecord(row) || !Object.hasOwn(row, 'value')) throw invalidSnapshot();
  return row.value;
}

function activeFocusItemIds(value: unknown): string[] {
  if (value == null || (isRecord(value) && value.items === undefined)) return [];
  if (!isRecord(value) || !Array.isArray(value.items)) throw invalidSnapshot();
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

/** The read-only focus tool on Pointron and Nucleum. */
export function currentFocusSessionTool(app: Exclude<InterfaceApp, 'memotron'>): McpFnToolDefinition<McpCaller> {
  return {
    name: 'current_focus_session',
    title: 'Get the current focus session',
    description: 'Returns the running session with its id, timer type, start time, planned duration in seconds, and active focus item ids. The planned duration is null for an open-ended timer. Returns { session: null } when no session is running.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readAnnotations,
    metadata: { [SCOPES_METADATA]: [interfaceContract[app].scopes.read] },
    handler: async (_args, caller) => structuredResult({ session: await caller.readFocusSession() })
  };
}
