import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountAuthority, workerName } from '../../account/scripts/wrangler-config.mjs';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The edge config of an environment: for each app of the account service's
 * `productDomains`, its stable MCP and API hosts (from `config/edge.json`)
 * and, for every region the environment deploys (in the account config's
 * region order), the region's account origin for the app and the service
 * binding to its account Worker.
 */
export function edgeApps(accountConfig, edgeConfig, environment) {
  const envConfig = accountConfig.environments?.[environment];
  const hosts = edgeConfig.environments?.[environment]?.hosts;
  if (!envConfig || !hosts) {
    throw new Error(`Unknown interfaces edge environment: ${environment}`);
  }
  const regionIds = Object.keys(accountConfig.regions).filter((id) => envConfig.regions?.[id]);
  return Object.entries(accountConfig.productDomains).map(([app, domain]) => ({
    app,
    mcpHost: renderHost(hosts.mcp, app, domain),
    apiHost: renderHost(hosts.api, app, domain),
    regions: regionIds.map((id) => ({
      id,
      authority: accountAuthority(accountConfig, environment, id, domain),
      binding: regionBinding(id),
      service: workerName(accountConfig, environment, id)
    }))
  }));
}

/** The service binding name of a region's account Worker, such as `ACCOUNT_INSOUTH`. */
export function regionBinding(regionId) {
  return `ACCOUNT_${regionId.toUpperCase().replaceAll('-', '_')}`;
}

/**
 * The route patterns of an app's stable hosts. The MCP host is new and wholly
 * the edge's. The API host may already serve other traffic (the live
 * `api.<app domain>` hosts are the legacy product API), so only the app's
 * versioned API and the protected resource metadata of its paths are routed
 * to the edge.
 */
export function edgeRoutePatterns(entry) {
  const api = `/v1/${entry.app}`;
  return [
    `${entry.mcpHost}/*`,
    `${entry.apiHost}${api}`,
    `${entry.apiHost}${api}/*`,
    `${entry.apiHost}/.well-known/oauth-protected-resource`,
    `${entry.apiHost}/.well-known/oauth-protected-resource${api}`,
    `${entry.apiHost}/.well-known/oauth-protected-resource${api}/*`
  ];
}

/**
 * The Wrangler config of an environment's edge Worker. Each region's account
 * Worker is a service binding: the account hosts are Worker routes in the
 * stable hosts' zones, and a Worker's `fetch` to a host in its own zone goes
 * to the origin without running the Worker routed there. Routes are left out
 * unless `includeRoutes` is set: like the account hosts, they are attached
 * once when the stable hosts go live.
 */
export function renderEdgeConfig(accountConfig, edgeConfig, environment, options = {}) {
  const apps = edgeApps(accountConfig, edgeConfig, environment);
  const zoneName = accountConfig.environments[environment].hosts?.zoneName;
  const services = new Map(apps.flatMap((entry) => entry.regions.map((region) => [region.binding, region.service])));
  const lines = [
    kv('name', `${edgeConfig.workerNamePrefix}-${environment}`),
    kv('main', options.main ?? edgeConfig.main),
    kv('compatibility_date', edgeConfig.compatibilityDate),
    'workers_dev = false',
    '',
    '[vars]',
    kv('INTERFACES_EDGE_CONFIG', JSON.stringify({ apps: apps.map(({ regions, ...entry }) => ({
      ...entry,
      regions: regions.map(({ id, authority, binding }) => ({ id, authority, binding }))
    })) }))
  ];
  for (const [binding, service] of services) {
    lines.push('', '[[services]]', kv('binding', binding), kv('service', service));
  }
  if (options.includeRoutes) {
    for (const entry of apps) {
      for (const pattern of edgeRoutePatterns(entry)) {
        lines.push('', '[[routes]]', kv('pattern', pattern));
        lines.push(kv('zone_name', zoneName ?? accountConfig.productDomains[entry.app]));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Writes an environment's config to `.wrangler/` and returns its path. */
export function writeEdgeConfig(environment, options = {}) {
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const accountConfig = readJson(path.join(serviceRoot, '../account/config/environments.json'));
  const edgeConfig = readJson(path.join(serviceRoot, 'config/edge.json'));
  const outputDir = path.join(serviceRoot, '.wrangler');
  fs.mkdirSync(outputDir, { recursive: true });
  const main = path.relative(outputDir, path.join(serviceRoot, edgeConfig.main)).split(path.sep).join('/');
  const outputPath = path.join(outputDir, `wrangler.${environment}${options.includeRoutes ? '.with-routes' : ''}.toml`);
  fs.writeFileSync(outputPath, renderEdgeConfig(accountConfig, edgeConfig, environment, { ...options, main }));
  return outputPath;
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
  try {
    console.log(writeEdgeConfig(environment, { includeRoutes: flags.includes('--with-routes') }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
