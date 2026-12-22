import { createHash, timingSafeEqual } from 'node:crypto';
import type { CloudflareDurableObjectNamespace } from '@authfn/lookup-cloudflare-do';

/** Header naming the lookup Durable Object a relayed call is for. */
const OBJECT_NAME_HEADER = 'x-lookup-object-name';

/** Bindings of the placement backfill relay Worker. */
export interface PlacementRelayEnv {
  AUTHFN_REGION_LOOKUP: CloudflareDurableObjectNamespace;
  /** SHA-256 (hex) of the run's bearer token, which only the CLI holds. */
  PLACEMENT_RELAY_TOKEN_SHA256: string;
}

/**
 * Worker that gives the placement backfill CLI access to the
 * `AUTHFN_REGION_LOOKUP` Durable Object, which only a Worker binding can
 * reach. It is never deployed: the CLI runs it through `wrangler dev --remote`
 * for the length of one run. Every request must carry that run's token. A
 * `GET` answers 204 so the CLI can tell the relay is ready.
 */
const placementRelay = {
  async fetch(request: Request, env: PlacementRelayEnv): Promise<Response> {
    if (!isAuthorized(request.headers.get('authorization'), env.PLACEMENT_RELAY_TOKEN_SHA256)) {
      return new Response(null, { status: 401 });
    }
    if (request.method === 'GET') {
      return new Response(null, { status: 204 });
    }
    const objectName = request.headers.get(OBJECT_NAME_HEADER);
    if (request.method !== 'POST' || !objectName) {
      return new Response(null, { status: 400 });
    }
    const lookup = env.AUTHFN_REGION_LOOKUP;
    return lookup.get(lookup.idFromName(objectName)).fetch(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await request.text()
    });
  }
};

export default placementRelay;

/** Returns a Durable Object namespace whose calls go through a running relay. */
export function createPlacementRelayNamespace(
  origin: string,
  token: string,
  send: typeof fetch = fetch
): CloudflareDurableObjectNamespace {
  return {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: (_input, init) =>
        send(origin, {
          ...init,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            [OBJECT_NAME_HEADER]: String(id)
          }
        })
    })
  };
}

/** SHA-256 of a relay token, in the form the relay Worker is configured with. */
export function hashRelayToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function isAuthorized(header: string | null, tokenHash: string | undefined): boolean {
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (!token || !tokenHash) {
    return false;
  }
  const given = Buffer.from(hashRelayToken(token));
  const expected = Buffer.from(tokenHash);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
