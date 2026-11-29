import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountAuthority } from '../../account/scripts/wrangler-config.mjs';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The edge config of an environment: for each app of the account service's
 * `productDomains`, its stable MCP and API hosts (from `config/edge.json`)
 * and the account origin of every region the environment deploys, in the
 * account config's region order.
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
    regions: regionIds.map((id) => ({ id, authority: accountAuthority(accountConfig, environment, id, domain) }))
  }));
}

/**
 * The Wrangler config of an environment's edge Worker. Routes are left out
 * unless `includeRoutes` is set: like the account hosts, they are attached
 * once when the stable hosts go live.
 */
export function renderEdgeConfig(accountConfig, edgeConfig, environment, options = {}) {
  const apps = edgeApps(accountConfig, edgeConfig, environment);
  const zoneName = accountConfig.environments[environment].hosts?.zoneName;
  const lines = [
    kv('name', `${edgeConfig.workerNamePrefix}-${environment}`),
    kv('main', options.main ?? edgeConfig.main),
    kv('compatibility_date', edgeConfig.compatibilityDate),
    'workers_dev = false',
    '',
    '[vars]',
    kv('INTERFACES_EDGE_CONFIG', JSON.stringify({ apps }))
  ];
  if (options.includeRoutes) {
    for (const entry of apps) {
      for (const host of [entry.mcpHost, entry.apiHost]) {
        lines.push('', '[[routes]]', kv('pattern', `${host}/*`));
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
