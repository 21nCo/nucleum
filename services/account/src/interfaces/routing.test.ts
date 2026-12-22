import { describe, expect, it } from 'vitest';
import { interfaceApps } from '@nucleum/schema/interfaces';
import { createMapAtomicKv } from '../testing/atomic-kv.js';
import { createAccountTestHarness } from '../testing/harness.js';
import {
  createInterfaceReplayStore,
  parseInterfaceRoutingKeyring,
  resolveInterfaceRouting
} from './routing.js';

const base = 'http://127.0.0.1:8787';
const KEYRING = JSON.stringify({ active: { keyId: 'test', secret: 'fake-routing-secret-'.repeat(3) } });
const PATHS = interfaceApps.flatMap((app) => [`/mcp/${app}`, `/v1/${app}`, `/v1/${app}/notes`]);

function post(harness: ReturnType<typeof createAccountTestHarness>, path: string, headers: Record<string, string> = {}) {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fake-token', 'content-type': 'application/json', ...headers },
    body: '{}'
  }));
}

describe('interface routes behind the edge', () => {
  it.each(PATHS)('refuses %s without a valid routing assertion', async (path) => {
    const harness = createAccountTestHarness({ interfaceRouting: { readKeyring: async () => KEYRING } });
    for (const assertion of [undefined, 'forged.assertion']) {
      const response = await post(harness, path, assertion ? { 'x-authfn-routing-assertion': assertion } : {});
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBeNull();
      expect(await response.json()).toHaveProperty('error.code', 'AUTHFN_ROUTING_ASSERTION_INVALID');
    }
  });

  it('leaves the other routes open', async () => {
    const harness = createAccountTestHarness({ interfaceRouting: { readKeyring: async () => KEYRING } });
    expect((await harness.app.fetch(new Request(`${base}/health`))).status).toBe(200);
    expect((await harness.app.fetch(new Request(`${base}/auth/session`))).status).not.toBe(503);
  });

  it.each([undefined, 'not json', '{"active":{"keyId":"test","secret":"short"}}'])(
    'answers 503, never serving, with the keyring %s',
    async (keyring) => {
      const harness = createAccountTestHarness({ interfaceRouting: { readKeyring: async () => keyring } });
      const response = await post(harness, '/v1/memotron/notes');
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'unavailable' });
    }
  );

  it.each(PATHS)('leaves %s to its own token check when the mode is off', async (path) => {
    const response = await post(createAccountTestHarness(), path);
    expect([401, 404, 405]).toContain(response.status);
    expect(await response.json()).toHaveProperty('code');
  });
});

describe('interface routing settings', () => {
  it('leaves the routes open only when the mode is unset or direct', () => {
    const readKeyring = async () => KEYRING;
    expect(resolveInterfaceRouting(undefined, readKeyring)).toBeUndefined();
    expect(resolveInterfaceRouting('direct', readKeyring)).toBeUndefined();
    expect(resolveInterfaceRouting('gateway', readKeyring)).toEqual({ readKeyring });
    expect(resolveInterfaceRouting('gatewya', readKeyring)).toEqual({ readKeyring });
    expect(resolveInterfaceRouting('', readKeyring)).toEqual({ readKeyring });
  });

  it.each(['null', '{}', '{"active":{"keyId":"a"}}', '{"active":{"keyId":"a","secret":"fake-b"},"previous":[{}]}'])(
    'rejects the keyring %s without quoting it',
    (raw) => {
      expect(() => parseInterfaceRoutingKeyring(raw)).toThrow(/^INTERFACES_ROUTING_KEYRING is missing or is not a routing keyring\.$/);
    }
  );
});

describe('interface replay store', () => {
  it('claims a nonce once, also when claims race', async () => {
    const store = createInterfaceReplayStore(createMapAtomicKv(), () => 1_000_000);
    const claims = await Promise.all([1, 2, 3].map(() => store.claim('aa-same', 1_020)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await store.claim('aa-other', 1_020)).toBe(true);
    expect(await store.claim('aa-same', 1_020)).toBe(false);
  });

  it('drops expired nonces when their slot is written', async () => {
    const values = new Map<string, string>();
    let now = 1_000_000;
    const store = createInterfaceReplayStore(createMapAtomicKv(values), () => now);
    await store.claim('aa-first', 1_020);
    now = 1_021_000;
    await store.claim('aa-second', 1_041);
    expect([...values.values()]).toEqual(['{"aa-second":1041}']);
  });
});
