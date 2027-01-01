import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import { createSecrets, listSecrets, updateSecret } from './secrets-store-client.mjs';
import { missingSecretsStoreId, resolveSecretsStoreId, secretStoreBindingsForEnvironment } from './wrangler-config.mjs';

const serviceRoot = path.resolve(import.meta.dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(serviceRoot, 'config/environments.json'), 'utf8'));
const environment = normalizeEnvironment(process.argv[2] ?? 'dev');
const replace = process.argv.includes('--replace');

if (!environment || !config.environments[environment]) {
  console.error('Usage: node scripts/sync-secrets-store.mjs <local|dev|pre|live> [--replace]');
  process.exit(1);
}

const envConfig = config.environments[environment];
const { accountId, token, missingMessage } = resolveCloudflareCredentials(envConfig.cloudflareCredentialsEnv);
if (!accountId || !token) {
  console.error(missingMessage);
  process.exit(1);
}

const storeIdEnv = envConfig.secretsStoreIdEnv;
if (storeIdEnv && !process.env[storeIdEnv]) {
  const storeIdOverride = readEnvValue(storeIdEnv);
  if (storeIdOverride) process.env[storeIdEnv] = storeIdOverride;
}

const missingStore = missingSecretsStoreId(config, environment);
if (missingStore) {
  console.error(`Cannot sync ${environment} secrets; configure the Secrets Store ID first:`);
  console.error(`- ${missingStore}`);
  process.exit(1);
}
const storeId = resolveSecretsStoreId(config, environment);

const envValues = readEnvironmentValues(environment);
const bindings = secretStoreBindingsForEnvironment(config, environment);
const missingLocalValues = bindings
  .map((binding) => binding.binding)
  .filter((binding) => !envValues[binding]);
if (missingLocalValues.length > 0) {
  console.error(`Missing local values for ${environment}: ${missingLocalValues.join(', ')}`);
  console.error(`Provide them in services/account/.env.${environment} or services/account/.env.local.`);
  process.exit(1);
}

const existing = await listSecrets(accountId, storeId, token);
const existingByName = new Map(existing.map((secret) => [secret.name, secret]));
const toCreate = [];

for (const binding of bindings) {
  const value = envValues[binding.binding];
  const existingSecret = existingByName.get(binding.secretName);
  if (!existingSecret) {
    toCreate.push({
      name: binding.secretName,
      value,
      scopes: ['workers'],
      comment: `Nucleus account ${environment} ${binding.binding}`
    });
    continue;
  }

  if (!replace) {
    console.log(`exists ${binding.secretName}`);
    continue;
  }

  await updateSecret(accountId, storeId, existingSecret.id, token, {
    value,
    scopes: ['workers'],
    comment: `Nucleus account ${environment} ${binding.binding}`
  });
  console.log(`updated ${binding.secretName}`);
}

if (toCreate.length > 0) {
  const created = await createSecrets(accountId, storeId, token, toCreate);
  for (const secret of created) {
    console.log(`created ${secret.name}`);
  }
}

if (toCreate.length === 0 && !replace) {
  console.log(`No missing ${environment} Secrets Store secrets.`);
}

function readEnvironmentValues(environment) {
  const result = {};
  for (const file of ['.env.local', `.env.${environment}`]) {
    const filePath = path.join(serviceRoot, file);
    if (!fs.existsSync(filePath)) continue;
    Object.assign(result, dotenv.parse(fs.readFileSync(filePath)));
  }
  return result;
}

function readEnvValue(key) {
  if (process.env[key]) return process.env[key];
  return readEnvironmentValues(environment)[key] || undefined;
}

/**
 * Reads the Cloudflare account ID and token for the selected environment.
 * Environments with `cloudflareCredentialsEnv` (dev/local in the 21n-dev
 * account) read only those variables and never fall back to the generic
 * production variables.
 */
function resolveCloudflareCredentials(credentialsEnv) {
  if (credentialsEnv) {
    return {
      accountId: readEnvValue(credentialsEnv.accountId),
      token: readEnvValue(credentialsEnv.token),
      missingMessage: `Set ${credentialsEnv.accountId} and ${credentialsEnv.token} for ${environment}.`
    };
  }
  return {
    accountId: readEnvValue('CLOUDFLARE_ACCOUNT_ID'),
    token: readEnvValue('CLOUDFLARE_SECRETS_STORE_TOKEN')
      ?? readEnvValue('CLOUDFLARE_API_TOKEN')
      ?? readEnvValue('CLOUDFLARE_USER_TOKEN'),
    missingMessage: 'Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_SECRETS_STORE_TOKEN or CLOUDFLARE_API_TOKEN.'
  };
}

function normalizeEnvironment(value) {
  const normalized = value.trim().toLowerCase();
  if (['local', 'dev', 'pre', 'live'].includes(normalized)) return normalized;
  return null;
}
