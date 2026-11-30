import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { McpFnTestClient, authenticatedHttpTarget } from '@mcpfn/testing';
import { interfaceApps, interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { createAccountTestHarness, type AccountTestHarness } from '../../testing/harness.js';
import { buildNoteTree } from './note-tree.js';

const base = 'http://127.0.0.1:8787';

type Headers = Record<string, string>;
type Body = Record<string, unknown>;

interface ToolResult {
  isError?: boolean;
  structuredContent?: Body;
  content?: { type: string; text?: string }[];
}

let harness: AccountTestHarness;
let cookie: Headers;
let sequence = 0;

async function call(path: string, headers: Headers, body: unknown): Promise<Response> {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  }));
}

/** Builds a throwaway sign-up credential at runtime that meets the password policy. */
function generateCredential(): string {
  return [randomUUID().toUpperCase(), randomUUID(), '!'].join('');
}

async function createKey(scopes: string[]): Promise<Headers> {
  const response = await call('/auth/api-keys', cookie, { name: scopes.join(' '), scopes });
  expect(response.status).toBe(201);
  const { data } = await response.json() as { data: { secret: string } };
  return { authorization: `Bearer ${data.secret}` };
}

const appToken = (app: InterfaceApp, access: 'read' | 'write') => {
  const { read, write } = interfaceContract[app].scopes;
  return createKey(access === 'read' ? [read] : [read, write]);
};

async function seed(...mutations: Body[]): Promise<void> {
  const response = await call('/datafn/mutation', cookie, mutations.map((mutation) => {
    sequence += 1;
    return { version: 1, clientId: 'capture-note-test', mutationId: `capture-note-${sequence}`, ...mutation };
  }));
  expect(response.status, await response.clone().text()).toBe(200);
}

/** Every stored node of the account, as its own session reads them, by id. */
async function storedNodes(): Promise<Map<string, Body>> {
  const response = await call('/datafn/query', cookie, { resource: 'node', version: 1, limit: 100, sort: ['id'] });
  expect(response.status, await response.clone().text()).toBe(200);
  const rows = ((await response.json()) as { result: { data: Body[] } }).result.data;
  expect(rows.length).toBeLessThan(100);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function withClient<T>(app: InterfaceApp, headers: Headers, run: (client: McpFnTestClient) => Promise<T>): Promise<T> {
  const client = await McpFnTestClient.connectTarget(authenticatedHttpTarget(`${base}/mcp/${app}`, {
    credential: { kind: 'api-key', headers },
    fetch: (input, init) => Promise.resolve(harness.app.fetch(new Request(input, init)))
  }));
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

async function ok(client: McpFnTestClient, tool: string, args: Body): Promise<Body> {
  const result = await client.callTool(tool, args) as ToolResult;
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  return result.structuredContent ?? {};
}

async function failure(client: McpFnTestClient, tool: string, args: Body): Promise<Body> {
  const result = await client.callTool(tool, args) as ToolResult;
  expect(result.isError, JSON.stringify(result)).toBe(true);
  return JSON.parse(result.content?.find((block) => block.type === 'text')?.text ?? '{}').error as Body;
}

const noteIds = (result: Body) => [result.note as Body, ...result.blocks as Body[]].map((node) => String(node.id));

beforeAll(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false });
  const response = await call('/auth/sign-up/password', { origin: base }, {
    email: 'mcp-capture-note@example.test', password: generateCredential(), sessionMode: 'hybrid'
  });
  expect(response.status).toBe(200);
  const cookies = response.headers.getSetCookie().map((entry) => entry.split(';')[0]);
  const csrf = cookies.find((entry) => entry.startsWith('nucleus.csrf='))?.split('=')[1] ?? '';
  cookie = { cookie: cookies.join('; '), 'x-authfn-csrf': csrf, origin: base };
});

describe('capture_note', () => {
  const served: Record<InterfaceApp, boolean> = { memotron: true, pointron: false, nucleum: true };

  it.each(interfaceApps)('is listed on %s only to write tokens of apps with nodes', async (app) => {
    const names = async (headers: Headers) =>
      withClient(app, headers, async (client) => (await client.listTools()).map((tool) => tool.name));
    expect(await names(await appToken(app, 'read'))).not.toContain('capture_note');
    for (const headers of [await appToken(app, 'write'), await createKey(['nucleum:*'])]) {
      expect((await names(headers)).includes('capture_note')).toBe(served[app]);
    }
  });

  it.each(['memotron', 'nucleum'] as const)('stores the note and its blocks on %s with an app write token and a nucleum token',
    async (app) => {
      const text = `# ${app} plan\nFirst step\n## Detail\n- More\n[x] Done`;
      for (const headers of [await appToken(app, 'write'), await createKey(['nucleum:*'])]) {
        await withClient(app, headers, async (client) => {
          const result = await ok(client, 'capture_note', { text });
          const ids = noteIds(result);
          expect(ids).toHaveLength(6);
          expect(result.note).toMatchObject({ contentType: 'NODULAR_MARKDOWN', label: `# ${app} plan`, text: `# ${app} plan` });
          expect((result.blocks as Body[]).map((block) => block.contentType))
            .toEqual(['HEADING1', 'SIMPLE_TEXT', 'HEADING2', 'LIST', 'CHECKLIST']);
          const stored = await storedNodes();
          for (const record of buildNoteTree(text, undefined, ids)) {
            expect(stored.get(String(record.id))).toMatchObject(record);
          }
          expect(await ok(client, 'get_node', { id: ids[3] })).toMatchObject({ id: ids[3], label: 'Detail', parent: ids[1] });
        });
      }
    });

  it('is not served to a pointron token or on the pointron server', async () => {
    const before = await storedNodes();
    for (const headers of [await appToken('pointron', 'write'), await createKey(['nucleum:*'])]) {
      await withClient('pointron', headers, async (client) => {
        await expect(client.callTool('capture_note', { text: 'Pointron note' })).rejects.toThrow('Tool capture_note not found');
      });
    }
    const response = await call('/mcp/memotron', {
      accept: 'application/json, text/event-stream', ...await appToken('pointron', 'write')
    }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capture_note', arguments: { text: 'Pointron note' } } });
    expect(response.status).toBe(403);
    expect([...(await storedNodes()).keys()]).toEqual([...before.keys()]);
  });

  it('refuses a read token with insufficient_scope and stores nothing', async () => {
    const { read, write } = interfaceContract.memotron.scopes;
    const before = await storedNodes();
    await withClient('memotron', await appToken('memotron', 'read'), async (client) => {
      expect(await failure(client, 'capture_note', { text: '# Denied' })).toMatchObject({
        code: 'insufficient_scope',
        details: { requiredScopes: [read, write], missingScopes: [write] }
      });
    });
    expect([...(await storedNodes()).keys()]).toEqual([...before.keys()]);
  });

  it('returns the first note for a repeat with the same idempotencyKey and text, and refuses the key with other text', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const args = { text: '# Replayed\nOnce', title: 'Replayed note', idempotencyKey: `capture-note-${randomUUID()}` };
      const first = await ok(client, 'capture_note', args);
      const stored = await storedNodes();
      expect(await ok(client, 'capture_note', args)).toEqual(first);
      expect(await failure(client, 'capture_note', { ...args, text: '# Replayed\nTwice' }))
        .toMatchObject({ code: 'idempotency_key_reused', details: { status: 422 } });
      expect(await failure(client, 'capture_note', { ...args, title: 'Other title' }))
        .toMatchObject({ code: 'idempotency_key_reused', details: { status: 422 } });
      expect(await storedNodes()).toEqual(stored);
    });
  });

  it('refuses an account with end-to-end encryption with end_to_end_encrypted and stores nothing', async () => {
    const encryption = (enabled: boolean) =>
      ({ resource: 'kv', operation: 'merge', id: 'kv:nucleum:e2ee', record: { value: { version: 1, enabled, updatedAt: 1 } } });
    const before = await storedNodes();
    await seed(encryption(true));
    try {
      await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
        expect(await failure(client, 'capture_note', { text: '# Plaintext\nSecret' }))
          .toMatchObject({ code: 'end_to_end_encrypted', details: { status: 409 } });
      });
      expect([...(await storedNodes()).keys()]).toEqual([...before.keys()]);
    } finally {
      await seed(encryption(false));
    }
  });

  it('indexes the note and its blocks for search', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const result = await ok(client, 'capture_note', { text: 'Opening\n# Nebulaheading\nNebulabody', title: 'Nebulatitle' });
      const ids = noteIds(result);
      const hits = async (q: string) =>
        ((await ok(client, 'search', { q })).data as Body[]).map((hit) => String(hit.id)).sort();
      expect(await hits('Nebulatitle')).toEqual([ids[0]]);
      // The heading's label, and the heading's text holding the line under it.
      expect(await hits('Nebulaheading')).toEqual([ids[0], ids[2]].sort());
      expect(await hits('Nebulabody')).toEqual([ids[2]]);
    });
  });

  it('refuses text it cannot store before writing', async () => {
    const before = await storedNodes();
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      expect(await failure(client, 'capture_note', { text: ' \n ' })).toMatchObject({
        code: 'validation_failed', details: { status: 422, errors: [{ pointer: '/text', detail: 'text must hold some text.' }] }
      });
      expect(await failure(client, 'capture_note', { text: Array.from({ length: 100 }, () => 'line').join('\n') })).toMatchObject({
        code: 'validation_failed', details: { errors: [{ pointer: '/text', detail: 'text may hold at most 99 lines.' }] }
      });
      expect(await failure(client, 'capture_note', { text: 'Note', collections: ['collection:any'] }))
        .toMatchObject({ code: 'MCPFN_INVALID_ARGUMENTS' });
    });
    expect([...(await storedNodes()).keys()]).toEqual([...before.keys()]);
  });
});
