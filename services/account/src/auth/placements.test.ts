import { randomUUID } from 'node:crypto';
import {
  createAuthFnBearerIdentityResolver,
  hashAuthFnCredential
} from '@authfn/multi-region';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory,
  identityKeyForUserId
} from '../lookup/placements.js';
import { cookiePairs, csrfFromCookies } from '../testing/cookies.js';
import {
  createMultiRegionAccountHarness,
  type AccountTestHarness,
  type MultiRegionAccountTestHarness
} from '../testing/harness.js';

const DAY_MS = 24 * 60 * 60 * 1000;

let multiRegion: MultiRegionAccountTestHarness | undefined;

afterEach(async () => {
  vi.useRealTimers();
  if (multiRegion) {
    await multiRegion.reset();
    multiRegion = undefined;
  }
});

function createPassword(): string {
  return [randomUUID().toUpperCase(), randomUUID(), '!'].join('');
}

async function callRegion(
  region: AccountTestHarness,
  authority: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
): Promise<Response> {
  return region.app.fetch(
    new Request(`${authority}${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: authority,
        'content-type': 'application/json',
        ...options.headers
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    })
  );
}

function sessionHeadersFrom(response: Response): Record<string, string> {
  const cookies = cookiePairs(response);
  const csrf = csrfFromCookies(cookies, 'nucleus')?.value ?? '';
  return {
    cookie: cookies.join('; '),
    'x-authfn-csrf': csrf
  };
}

async function signUpPassword(
  region: AccountTestHarness,
  authority: string,
  email: string
): Promise<{ userId: string; headers: Record<string, string> }> {
  const response = await callRegion(region, authority, '/auth/sign-up/password', {
    body: { email, password: createPassword() }
  });
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    data: { session: { actorId: string } };
  };
  return {
    userId: payload.data.session.actorId,
    headers: sessionHeadersFrom(response)
  };
}

describe('account-service identity and personal access token placements', () => {
  it('writes active user placements and manages token placements across create, revoke and expiry in two regions', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00.000Z') });
    multiRegion = createMultiRegionAccountHarness();
    const { primary: us, secondary: eu, regionLookupStore } = multiRegion;
    const usAuthority = us.regions[0]!.authority;
    const euAuthority = eu.regions[0]!.authority;

    const directory = createAccountPlacementDirectory(regionLookupStore);
    const credentialIndex = createAccountCredentialPlacementIndex(regionLookupStore);
    const resolveBearer = createAuthFnBearerIdentityResolver({ index: credentialIndex });

    const usEmail = `us-user-${randomUUID()}@example.test`;
    const euEmail = `eu-user-${randomUUID()}@example.test`;
    const usUser = await signUpPassword(us, usAuthority, usEmail);
    const euUser = await signUpPassword(eu, euAuthority, euEmail);

    const usPlacement = await directory.get(identityKeyForUserId(usUser.userId));
    const euPlacement = await directory.get(identityKeyForUserId(euUser.userId));
    expect(usPlacement).toMatchObject({
      identityKey: usUser.userId,
      regionId: 'us',
      epoch: 1,
      state: 'active'
    });
    expect(euPlacement).toMatchObject({
      identityKey: euUser.userId,
      regionId: 'eu',
      epoch: 1,
      state: 'active'
    });
    expect(await directory.get(usEmail)).toBeNull();
    expect(await directory.get(euEmail)).toBeNull();

    const shortExpiry = new Date(Date.now() + 2 * DAY_MS).toISOString();
    const longExpiry = new Date(Date.now() + 30 * DAY_MS).toISOString();
    const createLive = await callRegion(us, usAuthority, '/auth/api-keys', {
      headers: usUser.headers,
      body: { name: 'revoked-later', scopes: ['nucleum:read'], expiresAt: longExpiry }
    });
    expect(createLive.status).toBe(201);
    const liveKey = (
      (await createLive.json()) as { data: { keyId: string; secret: string } }
    ).data;
    const liveHash = hashAuthFnCredential(liveKey.secret);

    const createExpiring = await callRegion(eu, euAuthority, '/auth/api-keys', {
      headers: euUser.headers,
      body: { name: 'short-lived', scopes: ['nucleum:read'], expiresAt: shortExpiry }
    });
    expect(createExpiring.status).toBe(201);
    const expiringKey = (
      (await createExpiring.json()) as { data: { keyId: string; secret: string } }
    ).data;
    const expiringHash = hashAuthFnCredential(expiringKey.secret);

    expect(await credentialIndex.resolve(liveHash)).toEqual({
      credentialHash: liveHash,
      identityKey: usUser.userId,
      expiresAt: longExpiry
    });
    expect(
      await resolveBearer(
        new Request('https://mcp.nucleum.app/mcp/nucleum', {
          headers: { authorization: `Bearer ${liveKey.secret}` }
        })
      )
    ).toEqual({
      identityKey: usUser.userId,
      allowInitialPlacement: false
    });
    expect(await credentialIndex.resolve(expiringHash)).toEqual({
      credentialHash: expiringHash,
      identityKey: euUser.userId,
      expiresAt: shortExpiry
    });

    const revoke = await callRegion(us, usAuthority, `/auth/api-keys/${liveKey.keyId}`, {
      method: 'DELETE',
      headers: usUser.headers
    });
    expect(revoke.status).toBe(200);
    expect(await credentialIndex.resolve(liveHash)).toBeNull();
    expect(
      await resolveBearer(
        new Request('https://mcp.nucleum.app/mcp/nucleum', {
          headers: { authorization: `Bearer ${liveKey.secret}` }
        })
      )
    ).toBeNull();

    vi.setSystemTime(Date.now() + 3 * DAY_MS);
    expect(await credentialIndex.resolve(expiringHash)).toBeNull();
    expect(
      await resolveBearer(
        new Request('https://mcp.nucleum.app/mcp/nucleum', {
          headers: { authorization: `Bearer ${expiringKey.secret}` }
        })
      )
    ).toBeNull();

    const serializedLogs = JSON.stringify([
      ...us.logEvents(),
      ...eu.logEvents(),
      ...us.authEvents(),
      ...eu.authEvents()
    ]);
    expect(serializedLogs).not.toContain(liveKey.secret);
    expect(serializedLogs).not.toContain(expiringKey.secret);
  });

  it('writes an active identity placement on OTP sign-up and never stores a token secret in the lookup store', async () => {
    multiRegion = createMultiRegionAccountHarness();
    const { primary: us } = multiRegion;
    const usAuthority = us.regions[0]!.authority;
    const email = `otp-user-${randomUUID()}@example.test`;

    const send = await callRegion(us, usAuthority, '/auth/otp/send', {
      body: { email, purpose: 'sign-up' }
    });
    expect(send.status).toBe(200);
    const code = us.delivery.latest(email)?.code;
    expect(code).toBeTruthy();

    const verify = await callRegion(us, usAuthority, '/auth/otp/verify', {
      body: { email, purpose: 'sign-up', code, sessionMode: 'cookie' }
    });
    expect(verify.status).toBe(200);
    const verified = (await verify.json()) as { data: { session: { actorId: string } } };
    const userId = verified.data.session.actorId;
    const headers = sessionHeadersFrom(verify);

    const directory = createAccountPlacementDirectory(multiRegion.regionLookupStore);
    expect(await directory.get(identityKeyForUserId(userId))).toMatchObject({
      identityKey: userId,
      regionId: 'us',
      epoch: 1,
      state: 'active'
    });

    const created = await callRegion(us, usAuthority, '/auth/api-keys', {
      headers,
      body: { name: 'inspect-secret', scopes: ['nucleum:read'] }
    });
    expect(created.status).toBe(201);
    const { secret } = ((await created.json()) as { data: { secret: string } }).data;
    const hash = hashAuthFnCredential(secret);
    const rawEntry = await multiRegion.regionLookupStore.get(
      `authfn:credential-placement:${hash}`
    );
    expect(rawEntry).toBeTruthy();
    expect(rawEntry).not.toContain(secret);
  });

  it('tombstones the identity placement and retires personal access token placements on account deletion', async () => {
    multiRegion = createMultiRegionAccountHarness();
    const { primary: us, regionLookupStore } = multiRegion;
    const usAuthority = us.regions[0]!.authority;
    const email = `delete-user-${randomUUID()}@example.test`;
    const user = await signUpPassword(us, usAuthority, email);

    const created = await callRegion(us, usAuthority, '/auth/api-keys', {
      headers: user.headers,
      body: { name: 'before-delete', scopes: ['nucleum:read'] }
    });
    expect(created.status).toBe(201);
    const { secret } = ((await created.json()) as { data: { secret: string } }).data;
    const hash = hashAuthFnCredential(secret);

    const directory = createAccountPlacementDirectory(regionLookupStore);
    const credentialIndex = createAccountCredentialPlacementIndex(regionLookupStore);
    expect(await directory.get(user.userId)).toMatchObject({ state: 'active', regionId: 'us' });
    expect(await credentialIndex.resolve(hash)).toMatchObject({ identityKey: user.userId });

    const deleted = await callRegion(us, usAuthority, '/auth/account', {
      method: 'DELETE',
      headers: user.headers
    });
    expect(deleted.status).toBe(200);
    expect(await directory.get(user.userId)).toMatchObject({
      identityKey: user.userId,
      state: 'tombstoned',
      epoch: 2
    });
    expect(await credentialIndex.resolve(hash)).toBeNull();
  });
});
