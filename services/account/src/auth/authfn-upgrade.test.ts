import { createHmac, randomBytes } from 'node:crypto';
import { authFnPasswordPlugin } from '@authfn/password';
import { authfn, type AuthFnSessionRecord, type AuthFnTwoFactorEnrollmentRecord } from 'authfn';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountAuthfn } from '../auth.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import type { AccountWorkerEnv } from '../worker-env.js';
import { ACCOUNT_AUTH_NAMESPACE } from './constants.js';

const origin = 'http://127.0.0.1:8787';
const email = 'account-upgrade@example.test';
const password = 'test-initial-password';

let harness: AccountTestHarness;
let handle: (request: Request) => Response | Promise<Response>;

const nodeServer = vi.hoisted(() => ({ serve: vi.fn<(options: { fetch: Hono['fetch'] }) => void>() }));

vi.mock('@hono/node-server', () => nodeServer);
vi.mock('@hono/node-server/conninfo', () => ({ getConnInfo: () => ({ remote: {} }) }));
vi.mock('../db/node.js', () => ({ createNodeDatabase: runtimeDatabase }));
vi.mock('../db/cloudflare.js', () => ({ createCloudflareDatabase: runtimeDatabase }));
vi.mock('../files/processing-container.js', () => ({ FileProcessingContainer: class {} }));

function runtimeDatabase() {
  return { adapter: harness.database, close: async () => {} };
}

function useHarness(options: Parameters<typeof createAccountTestHarness>[0]) {
  harness = createAccountTestHarness(options);
  handle = (request) => harness.app.fetch(request);
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await harness.reset();
});

function call(path: string, body?: unknown, headers?: Record<string, string>) {
  return handle(new Request(`${origin}/auth${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
}

async function data<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json() as { data: T }).data;
}

async function refusal(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('nucleus.session='))).toBe(false);
  const body = await response.json() as { data?: unknown; error: { code: string; details: Record<string, string> } };
  expect(body.data).toBeUndefined();
  expect(body.error.code).toBe(code);
  return body.error;
}

function sessionHeaders(response: Response) {
  const cookie = response.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ');
  const csrf = /(?:^|; )nucleus\.csrf=([^;]+)/.exec(cookie)?.[1];
  expect(csrf).toBeTruthy();
  return { cookie, 'x-authfn-csrf': decodeURIComponent(csrf ?? '') };
}

async function signUp() {
  const response = await call('/sign-up/password', { email, password });
  const { session } = await data<{ session: { actorId: string } }>(response);
  return { userId: session.actorId, headers: sessionHeaders(response) };
}

async function sendOtp(purpose: string) {
  await data(await call('/otp/send', { email, purpose }));
  const code = harness.delivery.latest(email)?.code;
  expect(code).toBeTruthy();
  return { email, purpose, code };
}

function setDisabled(id: string, disabled: boolean) {
  return harness.database.update({
    model: 'users', namespace: ACCOUNT_AUTH_NAMESPACE,
    where: [{ field: 'id', operator: 'eq', value: id }],
    data: { metadata: { disabled } }
  });
}

describe('AuthFn upgrade at the account boundary', () => {
  beforeEach(() => useHarness({ enableRateLimit: false }));

  it('applies one normalized email OTP send budget across sign-in and password reset', async () => {
    for (let i = 0; i < 10; i += 1) {
      await data(await call('/otp/send', { email, purpose: 'sign-in' }));
      await data(await call('/password/reset/start', { email: email.toUpperCase() }));
    }
    await refusal(await call('/otp/send', { email, purpose: 'sign-up' }), 429, 'AUTHFN_RATE_LIMITED');
    expect(harness.delivery.messages()).toHaveLength(20);
    await data(await call('/otp/send', { email: 'other-account@example.test', purpose: 'sign-in' }));
  });

  it('counts failed guesses across OTP purposes for the same email', async () => {
    const signIn = await sendOtp('sign-in');
    const signUp = await sendOtp('sign-up');
    const verification = await sendOtp('verify-email');
    for (const otp of [signIn, signUp]) {
      const wrongCode = otp.code === '000000' ? '000001' : '000000';
      for (let i = 0; i < 5; i += 1) {
        await refusal(await call('/otp/verify', { ...otp, code: wrongCode }), 400, 'AUTHFN_OTP_INVALID');
      }
    }
    await refusal(await call('/otp/verify', verification), 429, 'AUTHFN_RATE_LIMITED');
  });

  it('revokes existing cookie and bearer sessions after a password reset', async () => {
    const { headers, userId } = await signUp();
    await data(await call('/otp/verify', await sendOtp('verify-email'), headers));
    const oldSession = await data<{ token: string }>(await call('/sign-in/password', { email, password, sessionMode: 'bearer' }));
    const bearer = { authorization: `Bearer ${oldSession.token}` };
    expect(await data(await call('/session', undefined, bearer))).toMatchObject({ session: { actorId: userId } });

    await data(await call('/password/reset/start', { email }));
    const code = harness.delivery.latest(email)?.code;
    const newPassword = 'test-replacement-password';
    expect(await data(await call('/password/reset/complete', { email, code, newPassword }))).toMatchObject({ passwordUpdated: true });
    for (const credential of [headers, bearer]) {
      expect(await data(await call('/session', undefined, credential))).toMatchObject({ session: null });
    }
    await refusal(await call('/sign-in/password', { email, password }), 401, 'AUTHFN_INVALID_CREDENTIALS');
    expect(await data(await call('/sign-in/password', { email, password: newPassword }))).toMatchObject({ session: { actorId: userId } });
  });

  it('denies disabled-account session lookup, OTP sign-in and native handoff', async () => {
    const { headers, userId } = await signUp();
    const { code } = await data<{ code: string }>(await call('/handoff/native/start', {}, headers));
    await setDisabled(userId, true);
    expect(await data(await call('/session', undefined, headers))).toMatchObject({ session: null });
    await refusal(await call('/otp/verify', await sendOtp('sign-in')), 401, 'AUTHFN_SESSION_REVOKED');
    await refusal(await call('/handoff/native/exchange', { code }), 401, 'AUTHFN_SESSION_REVOKED');

    await setDisabled(userId, false);
    expect(await data(await call('/handoff/native/exchange', { code }))).toMatchObject({ session: { actorId: userId } });
    await refusal(await call('/handoff/native/exchange', { code }), 409, 'AUTHFN_CONFLICT');
  });

  it('refuses cookie and bearer password sign-in before creating a session for a disabled actor', async () => {
    const { userId } = await signUp();
    const initialSessions = await sessionIds(userId);
    await setDisabled(userId, true);
    for (const sessionMode of ['cookie', 'bearer']) {
      await refusal(await call('/sign-in/password', { email, password, sessionMode }), 401, 'AUTHFN_SESSION_REVOKED');
    }
    expect(await sessionIds(userId)).toEqual(initialSessions);

    await setDisabled(userId, false);
    const enabled = await call('/sign-in/password', { email, password, sessionMode: 'bearer' });
    const { token } = await data<{ token: string }>(enabled);
    expect(await data(await call('/session', undefined, { authorization: `Bearer ${token}` })))
      .toMatchObject({ session: { actorId: userId } });
    expect(await sessionIds(userId)).toHaveLength(initialSessions.length + 1);
  });

  it('requires CSRF when setting a password with a cookie session', async () => {
    const verified = await call('/otp/verify', await sendOtp('sign-up'));
    const { session } = await data<{ session: { actorId: string } }>(verified);
    const headers = sessionHeaders(verified);
    await refusal(await call('/sign-up/password', { email, password }, { cookie: headers.cookie }), 409, 'AUTHFN_CONFLICT');
    await refusal(await call('/sign-in/password', { email, password }), 401, 'AUTHFN_INVALID_CREDENTIALS');
    expect(await data(await call('/sign-up/password', { email, password }, headers))).toMatchObject({ session: { actorId: session.actorId } });
  });

  it('retains the emailed code and password after cookie self-verification without CSRF is refused', async () => {
    const { headers, userId } = await signUp();
    const otp = await sendOtp('verify-email');
    await refusal(await call('/otp/verify', otp, { cookie: headers.cookie }), 403, 'AUTHFN_CSRF_INVALID');
    await data(await call('/otp/verify', otp, headers));
    expect(await data(await call('/sign-in/password', { email, password }))).toMatchObject({ session: { actorId: userId } });
  });

  it('revokes the unverified password and its sessions on the first OTP sign-in', async () => {
    const { headers, userId } = await signUp();
    const { token } = await data<{ token: string }>(
      await call('/sign-in/password', { email, password, sessionMode: 'bearer' })
    );
    const bearer = { authorization: `Bearer ${token}` };
    for (const credential of [headers, bearer]) {
      expect(await data(await call('/session', undefined, credential))).toMatchObject({ session: { actorId: userId } });
    }

    const otp = await sendOtp('sign-in');
    const response = await call('/otp/verify', otp);
    expect(await data(response)).toMatchObject({ session: { actorId: userId, methods: ['email-otp'] } });
    expect(await data(await call('/session', undefined, sessionHeaders(response)))).toMatchObject({ session: { actorId: userId } });
    for (const credential of [headers, bearer]) {
      expect(await data(await call('/session', undefined, credential))).toMatchObject({ session: null });
    }
    await refusal(await call('/sign-in/password', { email, password }), 401, 'AUTHFN_INVALID_CREDENTIALS');
    await refusal(await call('/otp/verify', otp), 409, 'AUTHFN_OTP_REPLAYED');
  });

  it('checks the password before disclosing that the email is unverified when verification is required', async () => {
    requireVerifiedEmailForPasswordSignIn();
    await signUp();
    await refusal(await call('/sign-in/password', { email, password: 'test-incorrect-password' }), 401, 'AUTHFN_INVALID_CREDENTIALS');
    await refusal(await call('/sign-in/password', { email, password }), 403, 'AUTHFN_EMAIL_NOT_VERIFIED');
  });

  it('bounds request bodies without relying on Content-Length', async () => {
    const body = JSON.stringify({ email, padding: 'a'.repeat(65536) });
    const response = await handle(new Request(`${origin}/auth/otp/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body
    }));
    await refusal(response, 413, 'AUTHFN_VALIDATION_ERROR');
    expect(harness.delivery.messages()).toHaveLength(0);
  });

  it('times out an incomplete request body before issuing a challenge', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    let canceled = false;
    const response = handle(new Request(`${origin}/auth/otp/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, duplex: 'half',
      body: new ReadableStream<Uint8Array>({
        start: (controller) => { stream = controller; },
        cancel: () => { canceled = true; }
      })
    } as RequestInit));
    try {
      await vi.advanceTimersByTimeAsync(5000);
      expect(canceled).toBe(true);
      await refusal(await response, 408, 'AUTHFN_VALIDATION_ERROR');
      expect(harness.delivery.messages()).toHaveLength(0);
    } finally {
      if (!canceled) stream.close();
    }
  });

  it('accepts a 1024-byte password and rejects a longer multibyte password', async () => {
    const maxPassword = String.fromCodePoint(0xe9).repeat(512);
    await refusal(await call('/sign-up/password', { email, password: `${maxPassword}a` }), 400, 'AUTHFN_VALIDATION_ERROR');
    await data(await call('/sign-up/password', { email, password: maxPassword }));
    await data(await call('/sign-in/password', { email, password: maxPassword }));
  });

  it('refuses password work when the KDF queue is full and permits a later retry', async () => {
    await signUp();
    const signIn = () => call('/sign-in/password', { email, password });
    const responses = await Promise.all(Array.from({ length: 32 }, signIn));
    expect(responses.some((response) => response.status === 200)).toBe(true);
    const refused = responses.filter((response) => response.status === 429);
    expect(refused.length).toBeGreaterThan(0);
    for (const response of refused) {
      await refusal(response, 429, 'AUTHFN_RATE_LIMITED');
    }
    expect(responses.every(({ status }) => status === 200 || status === 429)).toBe(true);
    await data(await signIn());
  });

  it.each(['x'.repeat(129), 'test id', 'test-request-id'])('validates the inbound request ID %s', async (id) => {
    const response = await call('/session', undefined, { 'x-request-id': id });
    const { requestId } = await response.json() as { requestId: string };
    expect(response.headers.get('x-request-id')).toBe(requestId);
    if (id === 'test-request-id') expect(requestId).toBe(id);
    else expect(requestId).toMatch(/^req_[0-9a-f]+$/);
  });

  it('refuses TOTP enrollment without an encryption key and leaves password sign-in available', async () => {
    const { headers, userId } = await signUp();
    await refusal(await call('/2fa/enroll', {}, headers), 400, 'AUTHFN_CONFIG_INVALID');
    expect(await readEnrollment(userId)).toBeNull();
    expect(await data(await call('/sign-in/password', { email, password }))).toMatchObject({ session: { actorId: userId } });
  });
});

describe('configured account TOTP', () => {
  beforeEach(() => {
    const key = randomBytes(32);
    useHarness({ twoFactorKeyResolver: () => key });
  });

  it('refuses session issuance when an actor is disabled between password and valid TOTP', async () => {
    const { challenge, secret, userId } = await enroll();
    const challengeId = await pendingChallenge();
    const initialSessions = await sessionIds(userId);
    await setDisabled(userId, true);
    await refusal(await challenge(challengeId, totp(secret)), 401, 'AUTHFN_SESSION_REVOKED');
    expect(await sessionIds(userId)).toEqual(initialSessions);

    await setDisabled(userId, false);
    vi.setSystemTime(Date.now() + 30_000);
    const enabled = await challenge(await pendingChallenge(), totp(secret));
    expect(await data(enabled)).toMatchObject({ session: { actorId: userId, methods: ['password', 'two-factor'] } });
    expect(await data(await call('/session', undefined, sessionHeaders(enabled)))).toMatchObject({ session: { actorId: userId } });
    expect(await sessionIds(userId)).toHaveLength(initialSessions.length + 1);
  });

  it('locks TOTP across password challenges and accepts a valid code after lockout expires', async () => {
    const { challenge, secret, userId } = await enroll();
    const initialAttemptCount = (await readEnrollment(userId))?.failedAttemptCount ?? 0;
    for (let i = 0; i < 9; i += 1) {
      if (i === 5) vi.setSystemTime(Date.now() + 61_000);
      const wrongCode = incorrectTotp(secret);
      await refusal(await challenge(await pendingChallenge(), wrongCode), 400, 'AUTHFN_2FA_INVALID_CODE');
    }
    expect(await readEnrollment(userId)).toMatchObject({
      failedAttemptCount: initialAttemptCount + 9,
      lockedUntil: null
    });
    await refusal(await challenge(await pendingChallenge(), incorrectTotp(secret)), 400, 'AUTHFN_2FA_INVALID_CODE');
    const lockedEnrollment = await readEnrollment(userId);
    const expiresAt = new Date(Date.now() + 900_000);
    expect(lockedEnrollment).toMatchObject({ lockedUntil: expiresAt });
    expect(lockedEnrollment?.failedAttemptCount).toBeGreaterThan(initialAttemptCount + 9);

    const lockedChallenge = await pendingChallenge();
    const error = await refusal(await challenge(lockedChallenge, totp(secret)), 429, 'AUTHFN_RATE_LIMITED');
    expect(error.details).toMatchObject({ scope: 'two-factor', reason: 'enrollment-locked', resetAt: expiresAt.toISOString() });
    expect(await readEnrollment(userId)).toEqual(lockedEnrollment);

    vi.setSystemTime(expiresAt);
    const response = await challenge(await pendingChallenge(), totp(secret));
    expect(await data(response)).toMatchObject({ session: { actorId: userId, methods: ['password', 'two-factor'] } });
    expect(await data(await call('/session', undefined, sessionHeaders(response)))).toMatchObject({ session: { actorId: userId } });
    const unlockedEnrollment = await readEnrollment(userId);
    expect(unlockedEnrollment).toMatchObject({ lockedUntil: null });
    expect(unlockedEnrollment?.failedAttemptCount).toBeGreaterThan(lockedEnrollment?.failedAttemptCount ?? 0);
  });

  it('allows only one of two concurrent challenges to spend the same recovery code', async () => {
    const { challenge, recoveryCodes, userId } = await enroll();
    const first = await pendingChallenge();
    const second = await pendingChallenge();
    const responses = await Promise.all([challenge(first, recoveryCodes[0]), challenge(second, recoveryCodes[0])]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400]);
    expect(await data(responses.find(({ status }) => status === 200)!)).toMatchObject({ session: { actorId: userId } });
    await refusal(responses.find(({ status }) => status === 400)!, 400, 'AUTHFN_2FA_INVALID_CODE');
  });
});

describe('runtime TOTP key inputs', () => {
  beforeEach(() => useHarness({}));

  it.each(['Node environment', 'Worker binding'] as const)('enrolls and verifies a TOTP code using the %s', async (runtime) => {
    const key = randomBytes(32).toString('base64');
    if (runtime === 'Node environment') {
      await useNodeRuntime(key);
    } else {
      const workerEnv = { AUTHFN_TOTP_ENCRYPTION_KEY: { get: async () => key } };
      await useWorkerRuntime(() => workerEnv);
    }

    const { challenge, secret, userId } = await enroll();
    expect(await data(await challenge(await pendingChallenge(), totp(secret)))).toMatchObject({
      session: { actorId: userId, methods: ['password', 'two-factor'] }
    });
  });

  it('fails closed across absent, malformed and unavailable Worker bindings and permits a later enrollment', async () => {
    const key = randomBytes(32).toString('base64');
    const ambientKey = randomBytes(32).toString('base64');
    vi.stubEnv('AUTHFN_TOTP_ENCRYPTION_KEY', ambientKey);
    const env: AccountWorkerEnv = {};
    await useWorkerRuntime(() => env);
    const { headers, userId } = await signUp();

    for (const binding of [
      undefined,
      { get: async () => key.replace(/=$/, '!') },
      { get: async () => randomBytes(31).toString('base64') },
      { get: async () => { throw new Error('Test key provider unavailable'); } }
    ]) {
      env.AUTHFN_TOTP_ENCRYPTION_KEY = binding;
      await refusal(await call('/2fa/enroll', {}, headers), 500, 'AUTHFN_INTERNAL_ERROR');
      expect(await readEnrollment(userId)).toBeNull();
    }

    env.AUTHFN_TOTP_ENCRYPTION_KEY = key;
    const { secret } = await data<{ secret: string }>(await call('/2fa/enroll', {}, headers));
    expect(process.env.AUTHFN_TOTP_ENCRYPTION_KEY === ambientKey).toBe(true);
    env.AUTHFN_TOTP_ENCRYPTION_KEY = undefined;
    await refusal(await call('/2fa/confirm', { code: totp(secret) }, headers), 500, 'AUTHFN_INTERNAL_ERROR');
    env.AUTHFN_TOTP_ENCRYPTION_KEY = { get: async () => key };
    expect(await data(await call('/2fa/confirm', { code: totp(secret) }, headers))).toMatchObject({ enabled: true });
  });
});

/** Captures the production Node handler without listening on a port. */
async function useNodeRuntime(key: string) {
  vi.stubEnv('AUTHFN_TOTP_ENCRYPTION_KEY', key);
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const handlers = signals.map((signal) => process.listeners(signal));
  try {
    await import('../node.js');
  } finally {
    signals.forEach((signal, index) => {
      for (const listener of process.listeners(signal)) {
        if (!handlers[index].includes(listener)) process.removeListener(signal, listener);
      }
    });
  }
  const [{ fetch }] = nodeServer.serve.mock.calls[0];
  handle = (request) => fetch(request);
}

async function useWorkerRuntime(readEnv: () => AccountWorkerEnv) {
  const { default: worker } = await import('../worker.js');
  vi.stubGlobal('ctx', undefined);
  handle = (request) => worker.fetch(request, readEnv());
}

async function sessionIds(userId: string) {
  const sessions = await harness.database.findMany<AuthFnSessionRecord>({
    model: 'sessions',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    where: [{ field: 'userId', operator: 'eq', value: userId }]
  });
  return sessions.map(({ id }) => id).sort();
}

/** Exercises the AuthFn route with the opt-in verified-email policy enabled. */
function requireVerifiedEmailForPasswordSignIn() {
  const { config } = accountAuthfn(harness.regions);
  const server = authfn({
    ...config,
    plugins: config.plugins.map((plugin) => plugin.name === 'password'
      ? authFnPasswordPlugin({ requireEmailVerifiedForSignIn: true })
      : plugin)
  }).createServer({
    database: harness.database,
    pluginRuntime: {
      emailOtp: { delivery: harness.delivery },
      socialOAuth: { ...harness.oauth.oauthPlugin, providers: harness.oauth.oauthProviders }
    }
  });
  handle = (request) => server.router.handle(request);
}

async function enroll() {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-02T03:04:05Z') });
  const { headers, userId } = await signUp();
  const { secret, recoveryCodes } = await data<{ secret: string; recoveryCodes: string[] }>(await call('/2fa/enroll', {}, headers));
  await data(await call('/2fa/confirm', { code: totp(secret) }, headers));
  vi.setSystemTime(Date.now() + 30_000);
  return { secret, recoveryCodes, userId, challenge: (challengeId: string, code: string) => call('/2fa/challenge', { challengeId, code }) };
}

function readEnrollment(userId: string) {
  return harness.database.findOne<Pick<AuthFnTwoFactorEnrollmentRecord, 'failedAttemptCount' | 'lockedUntil'>>({
    model: 'two_factor_enrollments',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    where: [{ field: 'userId', operator: 'eq', value: userId }]
  });
}

function incorrectTotp(secret: string) {
  const validCodes = [-1, 0, 1].map((offset) => totp(secret, offset));
  return ['000000', '000001', '000002', '000003'].find((code) => !validCodes.includes(code))!;
}

async function pendingChallenge() {
  const response = await call('/sign-in/password', { email, password });
  const { details } = await refusal(response, 401, 'AUTHFN_2FA_REQUIRED');
  expect(details.challengeId).toBeTruthy();
  return details.challengeId;
}

/** Generates a six-digit RFC 6238 value from the server-issued Base32 enrollment secret. */
function totp(secret: string, stepOffset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}
