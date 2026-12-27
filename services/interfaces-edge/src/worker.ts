import { Hono } from 'hono';
import { ApiProblem } from '../../account/src/api/problem.js';
import { registerAccountCors } from '../../account/src/http/cors.js';
import { createAccountCloudflareLookupStore } from '../../account/src/lookup/cloudflare-do.js';
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory
} from '../../account/src/lookup/placements.js';
import type { CloudflareSecretsStoreBinding } from '../../account/src/worker-env.js';
import { parseEdgeConfig, readableCorsOrigins } from './config.js';
import { createInterfacesEdge } from './edge.js';

/** The Worker's bindings, as `scripts/edge-config.mjs` renders them. */
export interface InterfacesEdgeEnv {
  INTERFACES_EDGE_CONFIG?: string;
  /** The account service's region lookup store, which holds the placements. */
  AUTHFN_REGION_LOOKUP?: DurableObjectNamespace;
  /** JSON keyring shared with the regions' account Workers. */
  INTERFACES_ROUTING_KEYRING?: CloudflareSecretsStoreBinding | string;
  /** One service binding per region's account Worker, such as `ACCOUNT_INSOUTH`. */
  [binding: string]: unknown;
}

/** Stands in for a missing lookup binding, so each request fails with the edge's own 503. */
const UNBOUND_LOOKUP: Pick<DurableObjectNamespace, 'idFromName' | 'get'> = {
  idFromName: unboundLookup,
  get: unboundLookup
};

function unboundLookup(): never {
  throw new Error('AUTHFN_REGION_LOOKUP is not bound.');
}

type EdgeHandler = (request: Request) => Promise<Response>;

const handlers = new WeakMap<InterfacesEdgeEnv, EdgeHandler>();

function createHandler(env: InterfacesEdgeEnv): EdgeHandler {
  const config = parseEdgeConfig(env.INTERFACES_EDGE_CONFIG);
  const store = createAccountCloudflareLookupStore(
    (env.AUTHFN_REGION_LOOKUP ?? UNBOUND_LOOKUP) as DurableObjectNamespace,
    config.authNamespace
  );
  const bindings = new Map(config.regions.map(({ id, binding }) => [id, env[binding] as Fetcher | undefined]));
  const keyring = env.INTERFACES_ROUTING_KEYRING;
  return createInterfacesEdge({
    config,
    placementDirectory: createAccountPlacementDirectory(store),
    credentialIndex: createAccountCredentialPlacementIndex(store),
    readKeyring: async () => (typeof keyring === 'string' ? keyring : keyring?.get()),
    fetch: async (regionId, request) => {
      const region = bindings.get(regionId);
      if (!region) throw new Error(`Region ${regionId} is not bound.`);
      return region.fetch(request);
    },
    log: (message, details) => console.error(message, details)
  });
}

/** Answers 503 to every request, readable by the allowed origins as far as the config still names them. */
function createUnconfiguredHandler(env: InterfacesEdgeEnv): EdgeHandler {
  const app = new Hono();
  registerAccountCors(app, readableCorsOrigins(env.INTERFACES_EDGE_CONFIG));
  app.all('*', () => new ApiProblem(503, 'unavailable', 'This service is not configured.', {}, {
    'retry-after': '30'
  }).toResponse());
  return async (request) => app.fetch(request);
}

/** The interfaces edge Worker: every app's stable MCP and API hosts. */
export default {
  async fetch(request: Request, env: InterfacesEdgeEnv): Promise<Response> {
    let handler = handlers.get(env);
    if (!handler) {
      try {
        handler = createHandler(env);
      } catch (error) {
        console.error('Interfaces edge is not configured', { error: error instanceof Error ? error.name : typeof error });
        return createUnconfiguredHandler(env)(request);
      }
      handlers.set(env, handler);
    }
    return handler(request);
  }
};
