import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createAuthFnCacheKey } from 'authfn/core/cache';
import { expect, it } from 'vitest';
import { cookiePairs } from '../testing/cookies.js';
import { createAccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_AUTH_NAMESPACE } from './constants.js';

it('sets a password for the existing cookie session after a regional lookup miss', async () => {
  const authority = 'http://127.0.0.1:8787';
  const email = 'regional-password@example.test';
  const password = 'test-new-password';
  const cookiePrefix = 'nucleus';
  const requireFromClient = createRequire(new URL('../../../../client/package.json', import.meta.url));
  const { createAuthFnRegionalClient } = await import(
    pathToFileURL(requireFromClient.resolve('@authfn/client')).href
  );
  const harness = createAccountTestHarness({ authority });
  let cookie = '';
  let csrfCookie = '';
  const requests: { path: string; status: number; hasMatchingCsrf: boolean }[] = [];
  const client = createAuthFnRegionalClient({
    defaultRegionId: 'local',
    resolveBaseUrl: () => `${authority}/auth`,
    clientOptions: {
      credentials: 'include',
      cookiePrefix,
      cookieAccessor: () => csrfCookie,
      fetch: async (...args: Parameters<typeof fetch>) => {
        const request = new Request(...args);
        request.headers.set('origin', authority);
        if (request.credentials === 'include' && cookie) {
          request.headers.set('cookie', cookie);
        }
        const response = await harness.app.fetch(request);
        const path = new URL(request.url).pathname;
        if (path === '/auth/otp/verify') {
          const cookies = cookiePairs(response);
          cookie = cookies.join('; ');
          csrfCookie = cookies.find((value) => value.startsWith(`${cookiePrefix}.csrf=`)) ?? '';
        }
        const csrf = decodeURIComponent(csrfCookie.slice(`${cookiePrefix}.csrf=`.length));
        requests.push({
          path,
          status: response.status,
          hasMatchingCsrf: Boolean(csrf) && request.headers.get('x-authfn-csrf') === csrf
        });
        return response;
      }
    }
  });

  try {
    const purpose = 'sign-up';
    expect(await client.sendOtp({ email, purpose })).toMatchObject({ ok: true });
    const code = harness.delivery.latest(email)?.code;
    if (!code) throw new Error('The test email did not receive a sign-up code');
    const verified = await client.verifyOtp({ email, purpose, code, sessionMode: 'cookie' });
    if (!verified.ok || !('session' in verified.data) || !verified.data.session) {
      throw new Error('OTP sign-up did not establish a cookie session');
    }
    const actorId = verified.data.session.actorId;
    expect(Boolean(csrfCookie)).toBe(true);
    expect(harness.regionLookupStore.records()).toHaveLength(1);
    harness.regionLookupStore.clear();
    const namespace = ACCOUNT_AUTH_NAMESPACE;
    await harness.database.delete({
      model: 'region_profiles',
      namespace,
      where: [{ field: 'userId', operator: 'eq', value: actorId }]
    });
    await harness.cacheStore.delete(createAuthFnCacheKey({ namespace }, 'region', email));
    requests.length = 0;

    const result = await client.signUpWithPassword({ email, password, sessionMode: 'cookie' });

    expect(requests).toEqual([
      { path: '/auth/regions/lookup', status: 200, hasMatchingCsrf: false },
      { path: '/auth/sign-up/password', status: 200, hasMatchingCsrf: true }
    ]);
    expect(result).toMatchObject({ ok: true, data: { session: { actorId } } });

    cookie = '';
    csrfCookie = '';
    expect(await client.signInWithPassword({ email, password })).toMatchObject({
      ok: true,
      data: { session: { actorId } }
    });
  } finally {
    await harness.reset();
  }
});
