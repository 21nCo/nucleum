import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { kvId } from '@datafn/core';
import { authenticatedHttpTarget, McpFnTestClient } from '@mcpfn/testing';
import type { InterfaceApp } from '@nucleum/schema/interfaces';
import { cookiePairs, csrfFromCookies } from './cookies.js';

/** The account origin used for in-process interface requests. */
export const ACCOUNT_TEST_ORIGIN = 'http://127.0.0.1:8787';

type RequestHandler = (request: Request) => Response | Promise<Response>;

/** Fields used by the MCP tool result assertions. */
export interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

/** Calls a tool and asserts that it returns success before exposing its structured content. */
export async function callSuccessfulTool(client: McpFnTestClient, tool: string, args: Record<string, unknown>) {
  const result = await client.callTool(tool, args) as ToolResult;
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.structuredContent ?? {};
}

/** Sends a JSON POST through the account app or a mounted service handler. */
export function postJson(handle: RequestHandler, path: string, headers: HeadersInit, body: unknown) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  return handle(new Request(new URL(path, ACCOUNT_TEST_ORIGIN), {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body)
  }));
}

/** Asserts HTTP 200 and reads the response body for diagnostics on failure. */
export async function expectPostOk(response: Response) {
  if (response.status !== 200) assert.equal(response.status, 200, await response.text());
}

/** Registers a test account and returns its session and CSRF request headers. */
export async function signUpAccount(handle: RequestHandler, email: string) {
  const origin = ACCOUNT_TEST_ORIGIN;
  const response = await postJson(handle, '/auth/sign-up/password', { origin }, {
    email,
    password: [randomUUID().toUpperCase(), randomUUID(), '!'].join(''),
    sessionMode: 'hybrid'
  });
  assert.equal(response.status, 200);
  const cookies = cookiePairs(response);
  const csrf = csrfFromCookies(cookies, 'nucleus');
  assert.ok(csrf?.value, 'Expected a Nucleus CSRF cookie');
  return { origin, cookie: cookies.join('; '), 'x-authfn-csrf': csrf.value };
}

/** Builds a KV merge with a canonical record ID and caller-supplied mutation identity. */
export function kvMergeMutation(key: string, value: unknown, clientId: string, mutationId: string) {
  return { resource: 'kv', version: 1, id: kvId(key), operation: 'merge', record: { value }, clientId, mutationId };
}

/** Issues an API key for the given scopes and returns its authorization header. */
export async function createAppKey(handle: RequestHandler, owner: HeadersInit, scopes: string[]) {
  const response = await postJson(handle, '/auth/api-keys', owner, { name: scopes.join(' '), scopes });
  assert.equal(response.status, 201);
  const { data } = await response.json() as { data: { secret: string } };
  return { authorization: `Bearer ${data.secret}` };
}

/** Prepares an authenticated MCP client fixture that closes after each operation. */
export function mcpClientFor(handle: RequestHandler) {
  return async function withClient<T>(
    app: InterfaceApp,
    headers: Record<string, string>,
    run: (client: McpFnTestClient) => Promise<T>
  ): Promise<T> {
    const client = await McpFnTestClient.connectTarget(authenticatedHttpTarget(`${ACCOUNT_TEST_ORIGIN}/mcp/${app}`, {
      credential: { kind: 'api-key', headers },
      fetch: (input, init) => Promise.resolve(handle(new Request(input, init)))
    }));
    try {
      return await run(client);
    } finally {
      await client.close();
    }
  };
}
