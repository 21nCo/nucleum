import { randomBytes } from 'node:crypto';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookiePairs, csrfFromCookies } from '../testing/cookies.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_AUTH_NAMESPACE } from './constants.js';

const OPEN = 'AUTHFN_TOTP_ENROLLMENT_OPEN';
const TEST_ACCOUNTS = 'AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS';
const password = 'test-initial-password';
const totpKey = randomBytes(32).toString('base64');

type Settings = Record<string, unknown>;

const nodeServer = vi.hoisted(() => ({ serve: vi.fn<(options: { fetch: Hono['fetch'] }) => void>() }));
const runtime = vi.hoisted(() => ({ database: undefined as unknown }));
const openDatabase = vi.hoisted(() => () => ({ adapter: runtime.database, close: async () => {} }));

vi.mock('@hono/node-server', () => nodeServer);
vi.mock('@hono/node-server/conninfo', () => ({ getConnInfo: () => ({ remote: {} }) }));
vi.mock('../db/node.js', () => ({ createNodeDatabase: openDatabase }));
vi.mock('../db/cloudflare.js', () => ({ createCloudflareDatabase: openDatabase }));
vi.mock('../files/processing-container.js', () => ({ FileProcessingContainer: class {} }));

/** Starts the Node entry without a port or signal handlers; settings come from the process environment. */
async function startNode() {
  const once = vi.spyOn(process, 'once').mockReturnValue(process);
  try {
    await import('../node.js');
  } finally {
    once.mockRestore();
  }
  const [{ fetch }] = nodeServer.serve.mock.calls[0];
  return (request: Request, settings: Settings) => {
    vi.stubEnv('AUTHFN_TOTP_ENCRYPTION_KEY', totpKey);
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value as string | undefined);
    return fetch(request);
  };
}

/** Loads the Worker entry; settings arrive as bindings of each request. */
async function startWorker() {
  const { default: worker } = await import('../worker.js');
  return (request: Request, settings: Settings) =>
    worker.fetch(request, { AUTHFN_TOTP_ENCRYPTION_KEY: totpKey, ...settings });
}

describe.each([
  ['Node', startNode],
  ['Worker', startWorker]
] as const)('authenticator enrollment in the %s runtime', (_name, start) => {
  let harness: AccountTestHarness;
  let send: Awaited<ReturnType<typeof start>>;
  let settings: Settings;
  let accounts = 0;

  beforeAll(async () => {
    harness = createAccountTestHarness();
    runtime.database = harness.database;
    send = await start();
  }, 60_000);

  beforeEach(() => {
    settings = {};
    vi.stubGlobal('ctx', undefined);
    vi.stubEnv(OPEN, undefined);
    vi.stubEnv(TEST_ACCOUNTS, undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(() => harness.reset());

  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const origin = 'http://127.0.0.1:8787';
    const response = await send(new Request(`${origin}/auth${path}`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    }), settings);
    const { data, error } = await response.json() as {
      data?: Record<string, any>;
      error?: { code: string; details: Record<string, string> };
    };
    return { response, status: response.status, data, error };
  }

  async function signUp() {
    accounts += 1;
    const email = `enrollment-${accounts}@example.test`;
    const { response, status, data } = await post('/sign-up/password', { email, password });
    expect(status).toBe(200);
    const cookies = cookiePairs(response);
    return {
      email,
      userId: data!.session.actorId as string,
      headers: { cookie: cookies.join('; '), 'x-authfn-csrf': csrfFromCookies(cookies, 'nucleus')!.value }
    };
  }

  function enrollmentOf(userId: string) {
    return {
      model: 'two_factor_enrollments',
      namespace: ACCOUNT_AUTH_NAMESPACE,
      where: [{ field: 'userId', operator: 'eq' as const, value: userId }]
    };
  }

  async function expectRefused({ userId, headers }: Awaited<ReturnType<typeof signUp>>) {
    expect(await post('/2fa/enroll', {}, headers)).toMatchObject({
      status: 403, error: { code: 'AUTHFN_2FA_ENROLLMENT_FORBIDDEN' }
    });
    expect(await harness.database.findOne(enrollmentOf(userId))).toBeNull();
  }

  it('enrolls a listed test account and refuses an ordinary user', async () => {
    const tester = await signUp();
    const ordinary = await signUp();
    settings = { [OPEN]: 'false', [TEST_ACCOUNTS]: `user_fake_other, ${tester.userId}` };

    await expectRefused(ordinary);
    const enrolled = await post('/2fa/enroll', {}, tester.headers);
    expect(enrolled).toMatchObject({ status: 200, data: { secret: expect.any(String) } });
    expect(await harness.database.findOne(enrollmentOf(tester.userId))).not.toBeNull();
    expect(await post('/2fa/confirm', { code: 'wrong' }, tester.headers)).toMatchObject({
      status: 400, error: { code: 'AUTHFN_2FA_INVALID_CODE' }
    });
  });

  it('refuses ordinary users when the settings are missing or malformed', async () => {
    const ordinary = await signUp();
    for (const malformed of [
      {},
      { [OPEN]: '', [TEST_ACCOUNTS]: '' },
      { [OPEN]: 'TRUE' },
      { [OPEN]: '1' },
      { [OPEN]: '"true"' },
      { [TEST_ACCOUNTS]: ' , ,' },
      { [TEST_ACCOUNTS]: '*' },
      { [TEST_ACCOUNTS]: ordinary.email },
      { [TEST_ACCOUNTS]: `${ordinary.userId}x` },
      { [TEST_ACCOUNTS]: `["${ordinary.userId}"]` }
    ]) {
      settings = { [OPEN]: undefined, [TEST_ACCOUNTS]: undefined, ...malformed };
      await expectRefused(ordinary);
    }
  });

  it('enrolls an ordinary user once enrollment is lifted, and keeps their sign-in when it is restricted again', async () => {
    const { email, userId, headers } = await signUp();
    settings = { [OPEN]: 'true' };
    const enrolled = await post('/2fa/enroll', {}, headers);
    expect(enrolled.status).toBe(200);

    settings = { [OPEN]: 'false' };
    expect(await post('/2fa/confirm', { code: '000000' }, headers)).toMatchObject({
      status: 403, error: { code: 'AUTHFN_2FA_ENROLLMENT_FORBIDDEN' }
    });

    await harness.database.update({ ...enrollmentOf(userId), data: { confirmedAt: new Date() } });
    const pending = await post('/sign-in/password', { email, password });
    expect(pending).toMatchObject({ status: 401, error: { code: 'AUTHFN_2FA_REQUIRED' } });
    const { challengeId } = pending.error!.details;
    expect(await post('/2fa/challenge', { challengeId, code: enrolled.data!.recoveryCodes[0] })).toMatchObject({
      status: 200, data: { session: { actorId: userId, methods: ['password', 'two-factor'] } }
    });
  });
});
