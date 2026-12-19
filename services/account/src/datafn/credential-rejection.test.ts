import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { AuthFnError } from 'authfn';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { createSyncServer, type SyncAuthProvider } from './server.js';

const base = 'http://127.0.0.1:8787';
const DAY_MS = 86_400_000;

type Headers = Record<string, string>;

const routes: [string, unknown][] = [
  ['/datafn/query', { resource: 'node', version: 1 }],
  ['/datafn/transact', { steps: [{ query: { resource: 'node', version: 1 } }] }],
  ['/datafn/push', { clientId: 'credential-test', mutations: [] }]
];

let harness: AccountTestHarness;
let cookie: Headers;

async function call(path: string, headers: Headers, body?: unknown, method?: string): Promise<Response> {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
}

/** Builds a throwaway sign-up credential at runtime that meets the password policy. */
function generateCredential(): string {
  return [randomUUID().toUpperCase(), randomUUID(), '!'].join('');
}

async function createKey(scopes: string[]): Promise<{ keyId: string; headers: Headers }> {
  const response = await call('/auth/api-keys', cookie, { name: scopes.join(' '), scopes });
  expect(response.status).toBe(201);
  const body = await response.json() as { data: { keyId: string; secret: string } };
  return { keyId: body.data.keyId, headers: { authorization: `Bearer ${body.data.secret}` } };
}

async function expectRejected(response: Response): Promise<void> {
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({
    ok: false,
    error: { code: 'FORBIDDEN', message: 'Authenticated session is required' }
  });
  expect(text).not.toMatch(/revoked|expired|api key|authfn/i);
}

beforeAll(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false });
  const signUp = await call('/auth/sign-up/password', { origin: base }, {
    email: 'credential-rejection@example.test',
    password: generateCredential(),
    sessionMode: 'hybrid'
  });
  expect(signUp.status).toBe(200);
  const cookies = signUp.headers.getSetCookie().map((value) => value.split(';')[0]);
  const csrf = cookies.find((value) => value.startsWith('nucleus.csrf='))?.split('=')[1] ?? '';
  cookie = { cookie: cookies.join('; '), 'x-authfn-csrf': csrf, origin: base };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DataFn routes with a refused bearer credential', () => {
  it('answer 401 to a revoked personal access token', async () => {
    const key = await createKey(['nucleum:*']);
    expect((await call('/datafn/query', key.headers, routes[0][1])).status).toBe(200);
    const revoked = await call(`/auth/api-keys/${encodeURIComponent(key.keyId)}`, cookie, undefined, 'DELETE');
    expect(revoked.ok).toBe(true);
    for (const [path, body] of routes) {
      await expectRejected(await call(path, key.headers, body));
    }
  });

  it('answer 401 to an expired personal access token', async () => {
    const key = await createKey(['nucleum:*']);
    expect((await call('/datafn/query', key.headers, routes[0][1])).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120 * DAY_MS);
    for (const [path, body] of routes) {
      await expectRejected(await call(path, key.headers, body));
    }
  });

  it('answer 401 to a malformed bearer', async () => {
    for (const authorization of ['Bearer not-a-real-token', 'Bearer']) {
      for (const [path, body] of routes) {
        await expectRejected(await call(path, { authorization }, body));
      }
    }
  });
});

describe('DataFn routes with an accepted or absent credential', () => {
  it('still answer 403 to a valid token of another app scope', async () => {
    const pointron = await createKey(['pointron:*']);
    const response = await call('/datafn/query', pointron.headers, routes[0][1]);
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toBeNull();
  });

  it('serve a cookie session and leave a request without a credential at 403', async () => {
    for (const [path, body] of routes) {
      expect((await call(path, cookie, body)).status).toBe(200);
      const anonymous = await call(path, {}, body);
      expect(anonymous.status).toBe(403);
      expect(anonymous.headers.get('www-authenticate')).toBeNull();
    }
  });
});

describe('DataFn context with an AuthFn provider error', () => {
  async function answer(error: Error): Promise<Response> {
    const auth: SyncAuthProvider = {
      authenticate: () => Promise.reject(error),
      authorizeMutation: () => Promise.reject(error)
    };
    const server = await createSyncServer({ auth, database: memoryAdapter({ debug: false }), rateLimit: false });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    return server.router.handle(new Request(`${base}/datafn/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer example-api-key' },
      body: JSON.stringify(routes[0][1])
    }));
  }

  it('answers a 403 AuthFnError with DataFn 403 and no AuthFn message', async () => {
    const response = await answer(new AuthFnError('AUTHFN_INSUFFICIENT_SCOPE', 'example scope refusal', { status: 403 }));
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(text).not.toContain('example scope refusal');
  });

  it('still answers 500 to an error that is not an AuthFn refusal', async () => {
    expect((await answer(new Error('example provider outage'))).status).toBe(500);
    expect((await answer(new AuthFnError('AUTHFN_INTERNAL_ERROR', 'example', { status: 500 }))).status).toBe(500);
  });
});

describe('DataFn routes with a refused Api-Key credential', () => {
  async function expectApiKeyChallenge(response: Response): Promise<void> {
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Api-Key');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Authenticated session is required' }
    });
    expect(text).not.toMatch(/revoked|expired|api key|authfn|invalid_token/i);
  }

  async function createApiKeySchemeKey(): Promise<{ keyId: string; headers: Headers }> {
    const key = await createKey(['nucleum:*']);
    const headers = { authorization: key.headers.authorization.replace(/^Bearer /, 'Api-Key ') };
    expect((await call('/datafn/query', headers, routes[0][1])).status).toBe(200);
    return { keyId: key.keyId, headers };
  }

  it.each([
    ['revoked', async (keyId: string) => {
      const revoked = await call(`/auth/api-keys/${encodeURIComponent(keyId)}`, cookie, undefined, 'DELETE');
      expect(revoked.ok).toBe(true);
    }],
    ['expired', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 120 * DAY_MS);
    }]
  ] as const)('answer 401 with a plain Api-Key challenge when the key is %s', async (_state, refuse) => {
    const key = await createApiKeySchemeKey();
    await refuse(key.keyId);
    for (const [path, body] of routes) {
      await expectApiKeyChallenge(await call(path, key.headers, body));
    }
  });

  it('answer 401 with a plain Api-Key challenge to a malformed key', async () => {
    for (const authorization of ['Api-Key not-a-real-token', 'Api-Key']) {
      for (const [path, body] of routes) {
        await expectApiKeyChallenge(await call(path, { authorization }, body));
      }
    }
  });
});
