import type { Hono } from 'hono';
import type { AuthFnEvent } from 'authfn';
import type { AuthFnRoutingKeyring, AuthFnRoutingReplayStore } from 'authfn/plugin-types';
import { createAuthFnCellPlacementMiddleware } from '@authfn/multi-region';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import type { SuperfunctionObservability } from '@superfunctions/observability';
import { ApiProblem } from '../api/problem.js';
import { createAccountPlacementDirectory, identityKeyForUserId } from '../lookup/placements.js';

type CellPlacementMiddleware = NonNullable<ReturnType<typeof createAuthFnCellPlacementMiddleware>>;

/** How a region that sits behind the interfaces edge verifies what the edge routes to it. */
export interface AccountInterfaceRouting {
  /** Reads the JSON keyring shared with the edge; see {@link parseInterfaceRoutingKeyring}. */
  readKeyring: () => Promise<string | undefined>;
}

/** What {@link registerInterfaceRouting} needs from the account service. */
export interface RegisterInterfaceRoutingInput {
  app: Hono;
  /** Unset leaves `/mcp` and `/v1` open to direct calls, which the token alone authorizes. */
  routing?: AccountInterfaceRouting;
  regionId: string;
  /** The region lookup store, which holds the identity placements. */
  lookupStore?: ConditionalKVStoreAdapter;
  /** Records the assertions already used, so none runs twice. */
  atomicKv?: ConditionalKVStoreAdapter;
  observability?: SuperfunctionObservability<AuthFnEvent>;
  logError?: (message: string, failure: { name: string }) => void;
}

const REPLAY_KEY_PREFIX = 'interfaces:routing-replay:';
const REPLAY_SLOT_LENGTH = 2;
const MAX_CLAIM_ATTEMPTS = 8;

/** The assertion audience of a region's `/mcp` and `/v1` routes, which the edge and the region must agree on. */
export function interfaceRoutingAudience(regionId: string): string {
  return `nucleum-interfaces:${regionId}`;
}

/**
 * The routing a deployment's mode asks for. Only an unset or `direct` mode
 * leaves the routes open, so an empty or misspelled one refuses direct calls.
 */
export function resolveInterfaceRouting(
  mode: string | undefined,
  readKeyring: AccountInterfaceRouting['readKeyring']
): AccountInterfaceRouting | undefined {
  return mode === undefined || mode === 'direct' ? undefined : { readKeyring };
}

/**
 * Parses the routing keyring the edge and the regions share:
 * `{"active":{"keyId","secret"},"previous":[...]}`. AuthFn checks the length
 * and uniqueness of its keys. No error quotes the value.
 */
export function parseInterfaceRoutingKeyring(raw: string | undefined): AuthFnRoutingKeyring {
  let keyring: Partial<AuthFnRoutingKeyring> | null = null;
  try {
    keyring = JSON.parse(raw ?? '') as Partial<AuthFnRoutingKeyring> | null;
  } catch {
    keyring = null;
  }
  const previous = keyring?.previous ?? [];
  if (!keyring?.active || !Array.isArray(previous) || ![keyring.active, ...previous].every(isSigningKey)) {
    throw new Error('INTERFACES_ROUTING_KEYRING is missing or is not a routing keyring.');
  }
  return { active: keyring.active, previous };
}

function isSigningKey(key: unknown): boolean {
  const { keyId, secret } = (key ?? {}) as { keyId?: unknown; secret?: unknown };
  return typeof keyId === 'string' && typeof secret === 'string';
}

/**
 * Remembers used assertion nonces until they expire. The nonces share a fixed
 * number of slots, each pruned when it is written, because the runtime store
 * drops an expired entry only when that key is read again and a key per
 * request would never be.
 */
export function createInterfaceReplayStore(
  store: ConditionalKVStoreAdapter,
  now: () => number = Date.now
): AuthFnRoutingReplayStore {
  return {
    async claim(nonce, expiresAt) {
      if (!store.compareAndSet) throw new Error('The replay store needs atomic compare-and-set.');
      const key = `${REPLAY_KEY_PREFIX}${nonce.slice(0, REPLAY_SLOT_LENGTH)}`;
      let stored = await store.get(key);
      for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt += 1) {
        const seconds = Math.floor(now() / 1000);
        const live = Object.entries(JSON.parse(stored ?? '{}') as Record<string, number>)
          .filter(([, expiry]) => expiry >= seconds);
        if (live.some(([used]) => used === nonce)) return false;
        const result = await store.compareAndSet({
          key,
          expected: stored,
          value: JSON.stringify(Object.fromEntries([...live, [nonce, expiresAt]]))
        });
        if (result.updated) return true;
        stored = result.existing ?? null;
      }
      throw new Error('The replay store is contended.');
    }
  };
}

/**
 * Makes `/mcp` and `/v1` refuse every request without a valid routing
 * assertion from the interfaces edge for this region, before a token is
 * checked. A region that cannot verify assertions (no keyring or store)
 * answers 503 instead of serving. Does nothing without `routing`. Must be
 * registered before the routes it guards.
 */
export function registerInterfaceRouting(input: RegisterInterfaceRoutingInput): void {
  const { app, routing } = input;
  if (!routing) return;
  let middleware: Promise<CellPlacementMiddleware> | undefined;
  const loadMiddleware = () => {
    middleware ??= createCellMiddleware(input, routing).catch((error: unknown) => {
      middleware = undefined;
      throw error;
    });
    return middleware;
  };
  for (const path of ['/mcp/*', '/v1/*']) {
    app.use(path, async (c, next) => {
      let verify: CellPlacementMiddleware;
      try {
        verify = await loadMiddleware();
      } catch (error) {
        input.logError?.('Interface routing is not configured', {
          name: error instanceof Error ? error.name : typeof error
        });
        return new ApiProblem(503, 'unavailable', 'This region cannot serve the request.', {}, {
          'retry-after': '30'
        }).toResponse();
      }
      return verify(c.req.raw, {} as Parameters<CellPlacementMiddleware>[1], async () => {
        await next();
        return c.res;
      });
    });
  }
}

async function createCellMiddleware(
  { regionId, lookupStore, atomicKv, observability }: RegisterInterfaceRoutingInput,
  routing: AccountInterfaceRouting
): Promise<CellPlacementMiddleware> {
  if (!lookupStore || !atomicKv) throw new Error('Interface routing needs the lookup and runtime stores.');
  const audience = interfaceRoutingAudience(regionId);
  const middleware = createAuthFnCellPlacementMiddleware(
    { basePath: '/auth', observability },
    {
      routing: {
        mode: 'gateway',
        publicAuthority: audience,
        placementDirectory: createAccountPlacementDirectory(lookupStore),
        identityKeyForIdentifier: identityKeyForUserId,
        identityKeyForUserId,
        cell: {
          regionId,
          audience,
          keyring: parseInterfaceRoutingKeyring(await routing.readKeyring()),
          replayStore: createInterfaceReplayStore(atomicKv),
          acceptLegacyRequestBinding: false
        }
      }
    },
    { unsignedGlobalRoutes: 'none' }
  );
  if (!middleware) throw new Error('AuthFn returned no placement middleware.');
  return middleware;
}
