import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import { createInterface } from 'node:readline';
import { debuglog, parseArgs } from 'node:util';
import { openKeyStore } from '@secfn/keychain';
import config from '../config/environments.json' with { type: 'json' };
import { createSecrets, listSecrets } from './secrets-store-client.mjs';
import {
  fileProcessingDatabaseSecretName,
  missingSecretsStoreId,
  regionVariable,
  resolveSecretsStoreId,
  secretStoreBindingsForEnvironment
} from './wrangler-config.mjs';

const tokenSetting = 'CLOUDFLARE_SECRETS_STORE_TOKEN';
const databaseSetting = 'DATAFN_DATABASE_URL';
const cursorSetting = 'FILEFN_LIST_CURSOR_KEY';
const r2Settings = ['FILEFN_R2_ACCESS_KEY_ID', 'FILEFN_R2_SECRET_ACCESS_KEY', 'FILEFN_R2_ACCOUNT_ID'];
const secretsStoreTimeoutMs = 30_000;
const usage = `Usage: npm --workspace @21n/account-service run region:setup -- <dev|pre|live> <region> [--migrate] [--change ${tokenSetting}|${databaseSetting} | --forget]`;

class SetupError extends Error {}

function options() {
  try {
    const { positionals: [environment, region, ...extra], values } = parseArgs({
      allowPositionals: true,
      options: { migrate: { type: 'boolean' }, change: { type: 'string' }, forget: { type: 'boolean' } }
    });
    if (!['dev', 'pre', 'live'].includes(environment) || extra.length ||
        !Object.hasOwn(config.environments[environment].regions, region) ||
        (values.change !== undefined && ![tokenSetting, databaseSetting].includes(values.change)) ||
        (values.forget && (values.change || values.migrate))) {
      throw new SetupError(usage);
    }
    return { environment, region, ...values };
  } catch {
    throw new SetupError(usage);
  }
}

/** Uses the deployment names even for bindings that are omitted until provisioned. */
function fileSecrets(environment, region, envConfig) {
  const provisioningConfig = {
    ...config,
    environments: { ...config.environments, [environment]: { ...envConfig, omitSecretsStoreBindings: [] } }
  };
  const names = new Map(secretStoreBindingsForEnvironment(provisioningConfig, environment, region)
    .map(({ binding, secretName }) => [binding, secretName]));
  const settings = r2Settings.map((setting) => {
    if (!names.has(setting)) throw new SetupError(`Configure ${setting} in config/environments.json.`);
    return { name: names.get(setting) };
  });
  settings.push({ name: fileProcessingDatabaseSecretName(environment, region) });
  if (names.has(cursorSetting)) settings.push({ name: names.get(cursorSetting), generate: true });
  return settings;
}

/** Read a single terminal line without echo or history when it holds a secret. */
async function ask(label, hidden = true) {
  if (hidden) process.stdout.write(`${label}: `);
  const input = createInterface({
    input: process.stdin, output: hidden ? undefined : process.stdout, terminal: true, historySize: 0
  });
  input.on('SIGINT', () => input.close());
  try {
    return await new Promise((resolve, reject) => {
      input.once('close', () => reject(new SetupError('Setup canceled. Run it again to resume.')));
      input.question(hidden ? '' : `${label}: `, (answer) => resolve(answer.trim()));
    });
  } finally {
    input.close();
    if (hidden) process.stdout.write('\n');
  }
}

function keyStoreError(reason, setting) {
  const step = {
    unavailable: 'Open a desktop session with an OS key store, then rerun.',
    locked: 'Unlock the OS key store, then rerun.',
    refused: 'Allow access to the OS key store, then rerun.'
  }[reason] ?? 'Check that the OS key store is unlocked and allows access, then rerun.';
  return new SetupError(`OS key store ${reason === 'unavailable' ? 'unavailable' : 'could not be accessed'} for ${setting}. ${step}`);
}

async function useKeyStore(keys, operation, setting, entry, ...args) {
  try {
    return await keys[operation](entry, ...args);
  } catch (error) {
    throw keyStoreError(error?.reason, setting);
  }
}

async function requiredInput(setting) {
  const value = await ask(setting);
  if (!value) throw new SetupError(`${setting} is required. Run setup again to resume.`);
  return value;
}

/**
 * Gives each sequential setup operation a deadline through pagination and response body reads.
 * The body is piped with the signal because Node 22 can lose fetch's own abort link during garbage collection.
 */
async function withSecretsStoreDeadline(operation, failureMessage) {
  const signal = AbortSignal.timeout(secretsStoreTimeoutMs);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const response = await originalFetch(url, { ...options, signal });
    return new Response(response.body?.pipeThrough(new TransformStream(), { signal }), response);
  };
  try {
    return await operation();
  } catch {
    throw new SetupError(signal.aborted
      ? 'Secrets Store request timed out. Run setup again to resume.'
      : failureMessage);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function migrateFileFn(environment, region, databaseUrl) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'filefn:migrate'], {
    cwd: new URL('../', import.meta.url),
    stdio: 'ignore',
    env: {
      ...process.env,
      DATAFN_DATABASE_URL: databaseUrl,
      DATAFN_DEPLOY_ENVIRONMENT: environment,
      DATAFN_DEV_ROOT_CA_PEM: environment === 'dev' ? process.env[regionVariable('DATAFN', region, 'ROOT_CA_PEM')] ?? '' : '',
      DOTENV_CONFIG_PATH: devNull,
      DOTENV_KEY: '',
      npm_config_logs_max: '0'
    }
  });
  if (result.status !== 0) {
    throw new SetupError(`filefn:migrate failed. Check ${databaseSetting} and database access, then rerun with --migrate.`);
  }
  console.log('FileFn migrations applied.');
}

async function run() {
  const { environment, region, migrate, change, forget } = options();
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new SetupError('Region setup needs an interactive terminal. Rerun it from a terminal.');
  }
  if (migrate && (!process.env.npm_execpath || debuglog('child_process').enabled)) {
    throw new SetupError('Run migrations through npm with child-process debugging disabled.');
  }
  const envConfig = config.environments[environment];
  const accountSetting = envConfig.cloudflareCredentialsEnv?.accountId ?? 'CLOUDFLARE_ACCOUNT_ID';
  const accountId = process.env[accountSetting]?.trim();
  if (!accountId || !/^[a-z0-9-]+$/i.test(accountId)) throw new SetupError(`Set ${accountSetting} to the Cloudflare account ID.`);
  const tokenEntry = `${environment}/${accountId}/${tokenSetting}`;
  const databaseEntry = `${environment}/${region}/${databaseSetting}`;
  const keys = openKeyStore({ service: 'Nucleum FileFn Region Setup' });
  const availability = await keys.available();
  if (!availability.ok) throw keyStoreError(availability.reason, 'regional setup credentials');
  if (forget) {
    await useKeyStore(keys, 'remove', tokenSetting, tokenEntry);
    await useKeyStore(keys, 'remove', databaseSetting, databaseEntry);
    console.log(`Forgot the local credentials for ${environment} ${region}.`);
    return;
  }

  const storeId = resolveSecretsStoreId(config, environment);
  if (missingSecretsStoreId(config, environment) || !/^[a-z0-9-]+$/i.test(storeId ?? '')) {
    throw new SetupError(`Configure the Secrets Store ID for ${environment}${envConfig.secretsStoreIdEnv ? ` using ${envConfig.secretsStoreIdEnv}` : ''}.`);
  }
  const settings = fileSecrets(environment, region, envConfig);
  console.log(`Environment ${environment}, region ${region}, Secrets Store ${storeId}.`);
  const storedToken = await useKeyStore(keys, 'get', tokenSetting, tokenEntry);
  const storedDatabase = await useKeyStore(keys, 'get', databaseSetting, databaseEntry);
  const saveToken = !storedToken || change === tokenSetting;
  const saveDatabase = !storedDatabase || change === databaseSetting;
  const token = saveToken ? await requiredInput(tokenSetting) : storedToken;
  const secrets = await withSecretsStoreDeadline(
    () => listSecrets(accountId, storeId, token, { allPages: true, redactErrors: true }),
    `Could not list the Secrets Store. Check ${tokenSetting}, its permissions and the store ID.`
  );
  const existing = new Set(secrets.map(({ name }) => name));
  const missing = settings.filter(({ name }) => !existing.has(name));
  for (const { name } of settings) console.log(`${existing.has(name) ? 'exists' : 'missing'} ${name}`);
  console.log('Existing Secrets Store values cannot be read back.');
  for (const [setting, value] of [[tokenSetting, storedToken], [databaseSetting, storedDatabase]]) {
    console.log(`${value ? 'exists' : 'missing'} in OS key store: ${setting}`);
  }
  if (environment !== 'dev' && (saveToken || saveDatabase || missing.length || migrate) &&
      await ask(`Type ${environment} to continue`, false) !== environment) {
    throw new SetupError('Environment confirmation did not match. Run setup again to resume.');
  }
  if (saveToken) await useKeyStore(keys, 'set', tokenSetting, tokenEntry, token);
  const databaseUrl = saveDatabase ? await requiredInput(databaseSetting) : storedDatabase;
  if (saveDatabase) await useKeyStore(keys, 'set', databaseSetting, databaseEntry, databaseUrl);
  for (const { name, generate } of missing) {
    const value = generate ? randomBytes(32).toString('base64') : await requiredInput(name);
    await withSecretsStoreDeadline(
      () => createSecrets(accountId, storeId, token, [{ name, value, scopes: ['workers'] }], {
        redirect: 'error', redactErrors: true
      }),
      `Could not create ${name} in the Secrets Store. Check store access and rerun to resume.`
    );
    console.log(`created ${name}`);
  }
  if (migrate) migrateFileFn(environment, region, databaseUrl);
}

await run().catch((error) => {
  console.error(error instanceof SetupError ? error.message : 'Region setup failed. Check the regional configuration and rerun.');
  process.exitCode = 1;
});
