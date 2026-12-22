import {
  AuthFnRegionLookupDurableObject,
  type CloudflareDurableObjectNamespace
} from '@authfn/lookup-cloudflare-do';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_AUTH_NAMESPACE } from '../auth/constants.js';
import relay, { createPlacementRelayNamespace, hashRelayToken } from './backfill-relay.js';
import { backfillAccountPlacements } from './backfill.js';
import { createAccountCloudflareLookupStore } from './cloudflare-do.js';
import { createAccountPlacementDirectory } from './placements.js';

const RELAY_TOKEN = 'fake-relay-token';

/** Durable Object namespace holding each named object's storage in memory. */
function createMemoryLookupNamespace() {
  const objects = new Map<string, AuthFnRegionLookupDurableObject>();
  const namespace: CloudflareDurableObjectNamespace = {
    idFromName: (name) => name,
    get(id) {
      const name = String(id);
      let object = objects.get(name);
      if (!object) {
        const storage = new Map<string, unknown>();
        object = new AuthFnRegionLookupDurableObject({
          storage: {
            get: async <T>(key: string) => storage.get(key) as T | undefined,
            put: async (key, value) => {
              storage.set(key, value);
            },
            delete: async (key) => storage.delete(key)
          }
        });
        objects.set(name, object);
      }
      const target = object;
      return { fetch: (input, init) => target.fetch(new Request(input, init)) };
    }
  };
  return { namespace, objectNames: () => [...objects.keys()] };
}

describe('placement backfill relay', () => {
  it('backfills into the Durable Objects the deployed Workers read', async () => {
    const lookup = createMemoryLookupNamespace();
    const env = { AUTHFN_REGION_LOOKUP: lookup.namespace, PLACEMENT_RELAY_TOKEN_SHA256: hashRelayToken(RELAY_TOKEN) };
    const relayed = createPlacementRelayNamespace('http://relay.example.test', RELAY_TOKEN, (input, init) =>
      relay.fetch(new Request(input as string, init), env)
    );
    const now = new Date('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    await database.create({
      model: 'users',
      namespace: ACCOUNT_AUTH_NAMESPACE,
      data: {
        id: 'user_a',
        primaryEmail: 'alice@example.test',
        emailVerifiedAt: now,
        metadata: null,
        createdAt: now,
        updatedAt: now
      }
    });

    const run = () =>
      backfillAccountPlacements({
        database,
        lookupStore: createAccountCloudflareLookupStore(relayed, ACCOUNT_AUTH_NAMESPACE),
        regionId: 'insouth',
        namespace: ACCOUNT_AUTH_NAMESPACE,
        now: () => now
      });
    expect((await run()).identities.inserted).toBe(1);
    expect((await run()).identities.unchanged).toBe(1);

    const worker = createAccountPlacementDirectory(
      createAccountCloudflareLookupStore(lookup.namespace, ACCOUNT_AUTH_NAMESPACE)
    );
    expect(await worker.get('user_a')).toMatchObject({ regionId: 'insouth', state: 'active', epoch: 1 });
    expect(lookup.objectNames().every((name) => name.startsWith(`${ACCOUNT_AUTH_NAMESPACE}:`))).toBe(true);
  });

  it.each([
    ['no token', {}],
    ['another token', { authorization: 'Bearer fake-other-token' }]
  ])('refuses a request with %s before touching the lookup store', async (_case, headers) => {
    const lookup = createMemoryLookupNamespace();
    const response = await relay.fetch(
      new Request('http://relay.example.test', {
        method: 'POST',
        headers: { ...headers, 'x-lookup-object-name': 'any' },
        body: '{}'
      }),
      { AUTHFN_REGION_LOOKUP: lookup.namespace, PLACEMENT_RELAY_TOKEN_SHA256: hashRelayToken(RELAY_TOKEN) }
    );
    expect(response.status).toBe(401);
    expect(lookup.objectNames()).toEqual([]);
  });

  it('refuses every request when the relay has no token', async () => {
    const lookup = createMemoryLookupNamespace();
    const response = await relay.fetch(
      new Request('http://relay.example.test', { headers: { authorization: 'Bearer ' } }),
      { AUTHFN_REGION_LOOKUP: lookup.namespace, PLACEMENT_RELAY_TOKEN_SHA256: '' }
    );
    expect(response.status).toBe(401);
  });
});
