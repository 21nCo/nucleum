import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { applyCloudflareCredentialAliases } from '../../../tools/cloudflare/credential-aliases.mjs';
import { missingHyperdriveIds, missingSecretsStoreId, renderWranglerConfig } from './wrangler-config.mjs';
import { workerAddressArguments } from './worker-addresses.mjs';
import { resolveWranglerBin } from './wrangler-bin.mjs';

const serviceRoot = path.resolve(import.meta.dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(serviceRoot, 'config/environments.json'), 'utf8'));
const environment = normalizeEnvironment(process.argv[2] ?? 'dev');
const regionsArg = process.argv.find((arg) => arg.startsWith('--regions='))?.slice('--regions='.length);
const portArg = process.argv.find((arg) => arg.startsWith('--port='))?.slice('--port='.length);

if (!environment || !config.environments[environment]) {
  console.error('Usage: node scripts/dev-multiregion.mjs <local|dev|pre|live>');
  process.exit(1);
}

const envConfig = config.environments[environment];
const regions = regionsArg ? regionsArg.split(',').map((entry) => entry.trim()).filter(Boolean) : Object.keys(config.regions);
if (portArg !== undefined && regions.length !== 1) {
  console.error('--port can only be used when running a single region.');
  process.exit(1);
}
if (portArg !== undefined && (!/^\d+$/.test(portArg) || Number(portArg) < 1 || Number(portArg) > 65535)) {
  console.error(`Invalid --port value: ${portArg}`);
  process.exit(1);
}
const missing = missingHyperdriveIds(config, environment, regions);
if (missing.length > 0) {
  console.error(`Cannot run ${environment} multi-region Worker dev; configure these Hyperdrive IDs first:`);
  for (const item of missing) {
    console.error(`- ${item}`);
  }
  process.exit(1);
}

const missingStore = missingSecretsStoreId(config, environment);
if (missingStore) {
  console.error(`Cannot run ${environment} multi-region Worker dev; configure the Secrets Store ID first:`);
  console.error(`- ${missingStore}`);
  process.exit(1);
}

const credentialsEnv = envConfig.cloudflareCredentialsEnv;
if (credentialsEnv && !applyCloudflareCredentialAliases(credentialsEnv)) {
  console.error(`Cannot run ${environment} multi-region Worker dev; set ${credentialsEnv.accountId} (and optionally ${credentialsEnv.token}).`);
  process.exit(1);
}
const wranglerConfig = renderWranglerConfig(serviceRoot, config, environment, { target: 'remote-preview' });
const wrangler = resolveWranglerBin();
const children = [];

for (const regionId of regions) {
  const region = config.regions[regionId];
  if (!region) {
    console.error(`Unknown region: ${regionId}`);
    process.exit(1);
  }
  const regionalEnv = envConfig.regions[regionId]?.wranglerEnv;
  if (!regionalEnv) {
    continue;
  }
  const port = portArg ?? String(region.localPort);
  const ip = process.env.DEVFN_HOST?.trim();
  const wranglerArgs = [wrangler, 'dev', '--config', wranglerConfig, '--env', regionalEnv, '--port', port, '--remote', ...workerAddressArguments(process.env)];
  if (ip) {
    wranglerArgs.push('--ip', ip);
  }
  const child = spawn(process.execPath, wranglerArgs, {
    cwd: serviceRoot,
    stdio: 'inherit',
    env: process.env
  });
  children.push(child);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const child of children) {
      child.kill(signal);
    }
    process.exit(0);
  });
}

function normalizeEnvironment(value) {
  const normalized = value.trim().toLowerCase();
  if (['local', 'dev', 'pre', 'live'].includes(normalized)) return normalized;
  return null;
}
