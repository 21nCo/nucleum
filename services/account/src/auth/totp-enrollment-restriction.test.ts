import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookiePairs, csrfFromCookies } from '../testing/cookies.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_TEST_ORIGIN, postJson } from '../testing/interface-requests.js';
import { ACCOUNT_AUTH_NAMESPACE } from './constants.js';
import { loadNodeRuntime, loadWorkerRuntime, totp, useRuntimeDatabase } from './tests/runtime.js';

const OPEN = 'AUTHFN_TOTP_ENROLLMENT_OPEN';
const TEST_ACCOUNTS = 'AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS';
const password = 'test-initial-password';
const totpKey = randomBytes(32).toString('base64');

type Settings = Record<string, unknown>;

/** Starts the Node entry; settings come from the process environment. */
async function startNode() {
  const handle = await loadNodeRuntime();
  return (request: Request, settings: Settings) => {
    vi.stubEnv('AUTHFN_TOTP_ENCRYPTION_KEY', totpKey);
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value as string | undefined);
    return handle(request);
  };
}

/** Starts the Worker entry; settings arrive as bindings of each request. */
async function startWorker() {
  let bindings: Settings = {};
  const handle = await loadWorkerRuntime(() => ({ AUTHFN_TOTP_ENCRYPTION_KEY: totpKey, ...bindings }));
  return (request: Request, settings: Settings) => {
    bindings = settings;
    return handle(request);
  };
}

describe.each([
  ['Node', startNode],
  ['Worker', startWorker]
] as const)('authenticator enrollment in the %s runtime', (name, start) => {
  let harness: AccountTestHarness;
  let send: Awaited<ReturnType<typeof start>>;
  let settings: Settings;
  let accounts = 0;

  beforeAll(async () => {
    harness = createAccountTestHarness();
    useRuntimeDatabase(() => harness.database);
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
    const response = await postJson(
      (request) => send(request, settings), `/auth${path}`, { origin: ACCOUNT_TEST_ORIGIN, ...headers }, body
    );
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
    expect(await post('/2fa/confirm', { code: totp(enrolled.data!.secret) }, tester.headers)).toMatchObject({
      status: 200, data: { enabled: true }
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

  if (name === 'Worker') {
    it.each([
      ['missing', () => undefined],
      ['unreadable', () => ({ get: async () => { throw new Error('Test binding unavailable'); } })]
    ])('forgets an earlier setting when its binding is %s', async (_state, binding) => {
      const ordinary = await signUp();
      for (const earlier of [{ [OPEN]: 'true' }, { [TEST_ACCOUNTS]: ordinary.userId }]) {
        settings = earlier;
        await signUp();
        expect(process.env).not.toMatchObject(earlier);
        settings = Object.fromEntries(Object.keys(earlier).map((key) => [key, binding()]));
        await expectRefused(ordinary);
      }
    });

    it('keeps a restricted request restricted while an open one overlaps it', async () => {
      const ordinary = await signUp();
      const findOne = harness.database.findOne.bind(harness.database);
      let reach!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => { reach = resolve; });
      const released = new Promise<void>((resolve) => { release = resolve; });
      const held = vi.spyOn(harness.database, 'findOne').mockImplementationOnce(async (query) => {
        reach();
        await released;
        return findOne(query);
      });
      try {
        settings = { [OPEN]: 'false' };
        const restricted = expectRefused(ordinary);
        await reached;
        settings = { [OPEN]: 'true' };
        const other = await signUp();
        expect((await post('/2fa/enroll', {}, other.headers)).status).toBe(200);
        release();
        await restricted;
      } finally {
        release();
        held.mockRestore();
      }
    });
  }

  it('enrolls an ordinary user once enrollment is lifted, and keeps their sign-in when it is restricted again', async () => {
    const { email, userId, headers } = await signUp();
    settings = { [OPEN]: 'true' };
    const enrolled = await post('/2fa/enroll', {}, headers);
    expect(enrolled.status).toBe(200);

    settings = { [OPEN]: 'false' };
    expect(await post('/2fa/confirm', { code: totp(enrolled.data!.secret) }, headers)).toMatchObject({
      status: 403, error: { code: 'AUTHFN_2FA_ENROLLMENT_FORBIDDEN' }
    });

    settings = { [OPEN]: 'true' };
    expect(await post('/2fa/confirm', { code: totp(enrolled.data!.secret) }, headers)).toMatchObject({
      status: 200, data: { enabled: true }
    });

    settings = { [OPEN]: 'false' };
    const pending = await post('/sign-in/password', { email, password });
    expect(pending).toMatchObject({ status: 401, error: { code: 'AUTHFN_2FA_REQUIRED' } });
    const { challengeId } = pending.error!.details;
    expect(await post('/2fa/challenge', { challengeId, code: enrolled.data!.recoveryCodes[0] })).toMatchObject({
      status: 200, data: { session: { actorId: userId, methods: ['password', 'two-factor'] } }
    });
  });
});
