import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAccountConfig } from '../../account/scripts/cloudflare-sync.mjs';
import {
  accountAuthority,
  INTERFACES_ROUTING_KEYRING,
  interfacesRoutingSecretName,
  missingSecretsStoreId,
  resolveSecretsStoreId,
  routeZoneName,
  webOrigins,
  workerName
} from '../../account/scripts/wrangler-config.mjs';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const METADATA_PATH = '/.well-known/oauth-protected-resource';

/**
 * The `INTERFACES_EDGE_CONFIG` of an environment: the regions the account
 * service deploys there, each with the service binding to its account Worker,
 * and the stable hosts of every app `config/edge.json` lists, with the regional account origins behind them.
 */
export function edgeConfigFor(accountConfig, edgeConfig, environment) {
  const envConfig = accountConfig.environments[environment];
  const hosts = edgeConfig.environments[environment]?.hosts;
  if (!envConfig || !hosts) throw new Error(`Unknown interfaces edge environment: ${environment}`);
  const regionIds = Object.keys(accountConfig.regions).filter((id) => envConfig.regions[id]);
  return {
    authNamespace: accountConfig.namespace,
    corsOrigins: webOrigins(accountConfig, environment),
    regions: regionIds.map((id) => ({ id, binding: regionBinding(id) })),
    apps: edgeConfig.apps.map((app) => {
      const domain = accountConfig.productDomains[app];
      if (!domain) throw new Error(`${app} has no product domain in the account config.`);
      return {
        app,
        mcpHost: renderHost(hosts.mcp, app, domain),
        apiHost: renderHost(hosts.api, app, domain),
        authorities: Object.fromEntries(
          regionIds.map((id) => [id, accountAuthority(accountConfig, environment, id, domain)])
        )
      };
    })
  };
}

/**
 * The route patterns of an app's stable hosts. The MCP host is wholly the
 * edge's. The live API hosts already serve the legacy product API, so only
 * the versioned API and its metadata are routed there. A Cloudflare pattern
 * is matched against the whole URL, query included, so each ends in `*`.
 */
export function edgeRoutePatterns({ app, mcpHost, apiHost }) {
  return [
    `${mcpHost}/*`,
    `${apiHost}/v1/${app}*`,
    `${apiHost}${METADATA_PATH}*`
  ];
}

/**
 * The Wrangler config of an environment's edge Worker. A region is reached
 * through a service binding: the account hosts are Worker routes in the
 * stable hosts' zones, and a Worker's `fetch` to its own zone skips them.
 * Routes are attached once when the stable hosts go live, so they are left
 * out unless `includeRoutes` is set.
 */
export function renderEdgeConfig(accountConfig, edgeConfig, environment, options = {}) {
  const config = edgeConfigFor(accountConfig, edgeConfig, environment);
  const envConfig = accountConfig.environments[environment];
  const lines = [
    kv('name', `${edgeConfig.workerNamePrefix}-${environment}`),
    kv('main', options.main ?? edgeConfig.main),
    kv('compatibility_date', edgeConfig.compatibilityDate),
    'compatibility_flags = ["nodejs_compat"]',
    'workers_dev = false',
    '',
    '[vars]',
    kv('INTERFACES_EDGE_CONFIG', JSON.stringify(config)),
    '',
    '[[durable_objects.bindings]]',
    kv('name', 'AUTHFN_REGION_LOOKUP'),
    kv('class_name', 'AuthFnRegionLookupDurableObject'),
    kv('script_name', envConfig.lookupWorkerName),
    '',
    '[[secrets_store_secrets]]',
    kv('binding', INTERFACES_ROUTING_KEYRING),
    kv('store_id', resolveSecretsStoreId(accountConfig, environment)),
    kv('secret_name', interfacesRoutingSecretName(environment))
  ];
  for (const { id, binding } of config.regions) {
    lines.push('', '[[services]]', kv('binding', binding), kv('service', workerName(accountConfig, environment, id)));
  }
  if (options.includeRoutes) {
    for (const entry of config.apps) {
      const zoneName = routeZoneName(envConfig, accountConfig.productDomains[entry.app]);
      for (const pattern of edgeRoutePatterns(entry)) {
        lines.push('', '[[routes]]', kv('pattern', pattern), kv('zone_name', zoneName));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Writes an environment's config to `.wrangler/` and returns its path. */
export function writeEdgeConfig(environment, { includeRoutes = false } = {}) {
  const accountConfig = readAccountConfig(path.resolve(serviceRoot, '../account'));
  const edgeConfig = JSON.parse(fs.readFileSync(path.join(serviceRoot, 'config/edge.json'), 'utf8'));
  const missingStore = missingSecretsStoreId(accountConfig, environment);
  if (missingStore) throw new Error(missingStore);
  const source = renderEdgeConfig(accountConfig, edgeConfig, environment, {
    includeRoutes,
    main: path.posix.join('..', edgeConfig.main)
  });
  const outputDir = path.join(serviceRoot, '.wrangler');
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `wrangler.${environment}.${includeRoutes ? 'with-routes' : 'deploy'}.toml`);
  fs.writeFileSync(outputPath, source);
  return outputPath;
}

function regionBinding(regionId) {
  return `ACCOUNT_${regionId.toUpperCase().replaceAll('-', '_')}`;
}

function renderHost(template, app, domain) {
  return template.replaceAll('{app}', app).replaceAll('{domain}', domain);
}

function kv(key, value) {
  return `${key} = ${JSON.stringify(String(value))}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [environment, ...flags] = process.argv.slice(2);
  if (!environment) {
    console.error('Usage: node scripts/edge-config.mjs <dev|pre|live> [--with-routes]');
    process.exit(1);
  }
  console.log(writeEdgeConfig(environment, { includeRoutes: flags.includes('--with-routes') }));
}
