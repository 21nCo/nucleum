import { structuredResult, type McpFnToolDefinition } from '@mcpfn/core';
import type { InterfaceApp } from '@nucleum/schema/interfaces';
import type { KvUpdate, RecordSetWrite } from '../../api/router.js';

export type JsonSchema = Record<string, unknown>;
export type CallToolResult = ReturnType<typeof structuredResult>;
export type ToolAnnotations = NonNullable<McpFnToolDefinition<McpCaller>['annotations']>;

/** One call a tool makes to its app's v1 REST API. */
export interface McpApiCall {
  method: 'GET' | 'POST' | 'PATCH';
  /** The route path with its parameters filled in and percent-encoded. */
  path: string;
  query?: URLSearchParams;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
}

/** The persisted details of the running timer, with duration in seconds. */
export interface CurrentFocusSession {
  id: string;
  type: 'COUNTDOWN' | 'COUNTUP' | 'PREDEFINED_INTERVALS';
  startedAt: string;
  plannedDurationSeconds: number | null;
  /** Null when the stored focus items cannot be tied to this session. */
  focusItemIds: string[] | null;
}

/**
 * The trusted context of one MCP request: the app, the scopes the caller's
 * token holds for it, and ways to call that app's v1 API as the caller.
 * Built by the HTTP route after authentication, never from tool arguments.
 */
export interface McpCaller {
  app: InterfaceApp;
  scopes: readonly string[];
  callApi(call: McpApiCall): Promise<Response>;
  /** Stores records together through the v1 API's `createRecordSet`, which has no route. */
  createRecordSet(write: RecordSetWrite): Promise<Response>;
  /** Replaces DataFn KV values together through the v1 API's `updateKv`, which has no route. */
  updateKv(update: KvUpdate): Promise<Response>;
  /** Reads the running focus session through DataFn as the authenticated caller. */
  readFocusSession(): Promise<CurrentFocusSession | null>;
}

/** Tool argument that carries the v1 API's `Idempotency-Key`. */
export const IDEMPOTENCY_ARGUMENT = 'idempotencyKey';
/** Tool metadata key listing the scopes a tool needs. */
export const SCOPES_METADATA = 'nucleum/requiredScopes';
/** Problem members that become the tool error's code and message rather than details. */
const PROBLEM_MEMBERS = new Set(['type', 'title', 'status', 'detail', 'code']);

const IDEMPOTENCY_KEY_PATTERN = '^[\\x21-\\x7e]{1,255}$';
const IDEMPOTENCY_KEY_FORMAT = 'Client-chosen key (1 to 255 printable ASCII characters) that makes retries safe: ';

/** The `idempotencyKey` argument of tools that create records, including the capture tools. */
export const idempotencySchema: JsonSchema = {
  type: 'string',
  pattern: IDEMPOTENCY_KEY_PATTERN,
  description:
    IDEMPOTENCY_KEY_FORMAT + 'repeating the call with the same key and arguments does not write again and ' +
    'returns the record\'s current state. A key is remembered for 24 hours; reusing it with other arguments ' +
    'fails with `idempotency_key_reused`. A create key keeps deriving the same record ID after that, so ' +
    'repeating the create later never makes a second record; a repeat after that record is gone can fail ' +
    'with `idempotency_conflict` rather than create it again, so use a new key to create a fresh record.'
};

/** The `idempotencyKey` argument of tools that update a record. */
export const updateIdempotencySchema: JsonSchema = {
  type: 'string',
  pattern: IDEMPOTENCY_KEY_PATTERN,
  description:
    IDEMPOTENCY_KEY_FORMAT + 'repeating the update with the same key and arguments does not write again and ' +
    'returns the record\'s current state, even after a later change to the record (or `not_found` once it is ' +
    'trashed, deleted or hidden), so use a new key to apply the update again. A key is remembered for 24 hours; reusing it with other arguments in that time fails ' +
    'with `idempotency_key_reused`, and a repeat while the first update is still running can fail with ' +
    '`idempotency_in_progress`.'
};

export const readAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};

/**
 * The tool result for a v1 API response: its JSON body as structured
 * content, or a tool error that keeps the problem's code, its detail as the
 * message and its other members (such as `errors`) with the status as details.
 * The error is thrown as a plain `{ code, message, details }` object, which
 * reaches the client with its code; an Error's would be withheld.
 */
export async function toolResult(response: Response): Promise<CallToolResult> {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (response.ok && body !== null && typeof body === 'object' && !Array.isArray(body)) {
    return structuredResult(body);
  }
  const problem = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const retryAfter = response.headers.get('retry-after');
  throw {
    code: typeof problem.code === 'string' ? problem.code : 'api_error',
    message: typeof problem.detail === 'string' ? problem.detail : `The API answered ${response.status}.`,
    details: {
      status: response.status,
      ...Object.fromEntries(Object.entries(problem).filter(([member]) => !PROBLEM_MEMBERS.has(member))),
      ...(retryAfter ? { retryAfter } : {})
    }
  };
}
