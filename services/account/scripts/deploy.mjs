import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { applyCloudflareCredentialAliases } from '../../../tools/cloudflare/credential-aliases.mjs';
import { missingHyperdriveIds, missingSecretsStoreId, renderWranglerConfig } from './wrangler-config.mjs';

const serviceRoot = path.resolve(import.meta.dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(serviceRoot, 'config/environments.json'), 'utf8'));

const environment = normalizeEnvironment(process.argv[2] ?? 'dev');
const regionsArg = process.argv.find((arg) => arg.startsWith('--regions='))?.split('=')[1];
const regions = regionsArg ? regionsArg.split(',').map((entry) => entry.trim()).filter(Boolean) : Object.keys(config.regions);
const dryRun = process.argv.includes('--dry-run');
const outdirArg = process.argv.find((arg) => arg.startsWith('--outdir='))?.slice('--outdir='.length);
const phase = process.argv.find((arg) => arg === '--phase' || arg.startsWith('--phase='))?.slice('--phase='.length);
const usage = 'Usage: node scripts/deploy.mjs <dev|pre|live> [--regions=insouth,useast,euwest] [--dry-run [--outdir=<dir>]] [--phase=migrate|workers]';

if (!environment || !config.environments[environment] || (outdirArg !== undefined && (!dryRun || !outdirArg.trim()))) {
  console.error(usage);
  process.exit(1);
}
if (phase !== undefined && (
  !['migrate', 'workers'].includes(phase) || dryRun || environment !== 'dev' ||
  process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/dev' || !process.env.GITHUB_SHA
)) {
  console.error('--phase=migrate|workers requires a non-dry-run dev deployment in GitHub Actions on the dev branch.');
  process.exit(1);
}
const outdir = outdirArg ? path.resolve(process.env.INIT_CWD ?? process.cwd(), outdirArg) : null;

const envConfig = config.environments[environment];
const missing = missingHyperdriveIds(config, environment, regions);

if (missing.length > 0) {
  console.error(`Cannot deploy ${environment}; configure these Hyperdrive IDs first:`);
  for (const item of missing) {
    console.error(`- ${item}`);
  }
  process.exit(1);
}

const credentialsEnv = config.environments[environment].cloudflareCredentialsEnv;
const hasDevCredentialAliases = Boolean(
  credentialsEnv && process.env[credentialsEnv.accountId]?.trim() && process.env[credentialsEnv.token]?.trim()
);
if (credentialsEnv && !hasDevCredentialAliases && !/^(1|true)$/i.test(process.env.CI ?? '') && !dryRun) {
  console.error(`Cannot deploy ${environment} manually; set ${credentialsEnv.accountId} and ${credentialsEnv.token} (CI passes the selected credentials as CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN).`);
  process.exit(1);
}
applyCloudflareCredentialAliases(credentialsEnv);
if (phase === 'workers' && (!process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || !process.env.CLOUDFLARE_API_TOKEN?.trim())) {
  console.error('Missing Cloudflare token or account ID for dev (CLOUDFLARE_DEV_API_TOKEN / CLOUDFLARE_DEV_ACCOUNT_ID).');
  process.exit(1);
}

const missingStore = missingSecretsStoreId(config, environment);
if (missingStore) {
  if (!dryRun) {
    console.error(`Cannot deploy ${environment}; configure the Secrets Store ID first:`);
    console.error(`- ${missingStore}`);
    process.exit(1);
  }
  console.warn(`Warning (dry run): Secrets Store ID is a placeholder: ${missingStore}`);
}

const buildRoot = dryRun ? privateBuildRoot() : serviceRoot;
const wranglerConfig = renderWranglerConfig(buildRoot, config, environment, { target: dryRun ? 'bundle' : 'deploy' });

const migrationTargets = regions.flatMap((region) => [
  { region, prefix: 'DATAFN', script: 'datafn:migrate', urlEnv: 'DATAFN_DATABASE_URL' },
  { region, prefix: 'AUTHFN', script: 'authfn:migrate', urlEnv: 'DATABASE_URL' }
]);

if (!dryRun && phase !== 'workers') {
  const missingUrls = migrationTargets
    .map(({ region, prefix }) => regionVariable(prefix, region, 'DATABASE_URL'))
    .filter((variable) => !process.env[variable]?.trim());
  if (missingUrls.length > 0) {
    console.error(`Cannot deploy ${environment}; set these database URL secrets first (no region was migrated):`);
    for (const variable of missingUrls) {
      console.error(`- ${variable}`);
    }
    process.exit(1);
  }
  if (phase === 'migrate') verifyDevTip();
  for (const { region, ...target } of migrationTargets) {
    migrateRegionalDatabase(region, target);
  }
}

if (phase === 'migrate') process.exit(0);

run('npm', ['run', 'build', ...(dryRun ? ['--', '--outDir', path.join(buildRoot, 'dist')] : [])]);
if (phase === 'workers') verifyDevTip();
deployWorker(envConfig.lookupWorkerEnv);

for (const region of regions) {
  deployWorker(envConfig.regions[region].wranglerEnv);
}

/** Verifies that a workflow phase is still running the current dev commit before it writes. */
function verifyDevTip() {
  const result = spawnSync('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/dev'], {
    cwd: serviceRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  });
  if (result.status !== 0) {
    console.error('Could not read the current dev commit.');
    process.exit(1);
  }
  if (result.stdout.split('\t', 1)[0] !== process.env.GITHUB_SHA) {
    console.error('Dev moved. Deploy from the current dev commit.');
    process.exit(1);
  }
}

/**
 * Creates the directory a dry run builds into and bundles from, removed when
 * the process exits. It sits under `.wrangler/` so the build still resolves
 * this service's `node_modules`, and each dry run has its own, so concurrent
 * dry runs never rewrite `dist/` while another one bundles it.
 */
function privateBuildRoot() {
  const wranglerDir = path.join(serviceRoot, '.wrangler');
  fs.mkdirSync(wranglerDir, { recursive: true });
  const root = fs.mkdtempSync(path.join(wranglerDir, 'dry-run-'));
  process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Runs `wrangler deploy` for one Wrangler env. With `--outdir=<dir>` (dry runs
 * only) the bundle and its esbuild metafile are kept under
 * `<dir>/<wranglerEnv>/` so the build output can be inspected.
 */
function deployWorker(wranglerEnv) {
  const bundleArgs = outdir
    ? ['--outdir', path.join(outdir, wranglerEnv), '--metafile', path.join(outdir, wranglerEnv, 'meta.json')]
    : [];
  run('wrangler', ['deploy', '--config', wranglerConfig, '--env', wranglerEnv, ...(dryRun ? ['--dry-run'] : []), ...bundleArgs]);
}

/**
 * Applies one migration history to one region's database before any worker
 * deploys. The URL comes from `<prefix>_<REGION>_DATABASE_URL` and is passed to
 * the npm script as `urlEnv`; dev deploys may pin that database's root CA with
 * `<prefix>_<REGION>_ROOT_CA_PEM`. Every selected region's URLs are checked
 * before the first region migrates; a failed migration stops the deploy.
 */
function migrateRegionalDatabase(region, { prefix, script, urlEnv }) {
  const variable = regionVariable(prefix, region, 'DATABASE_URL');
  const databaseUrl = process.env[variable].trim();
  const rootCaVariable = regionVariable(prefix, region, 'ROOT_CA_PEM');
  run('npm', ['run', script], {
    [urlEnv]: databaseUrl,
    [`${prefix}_DEPLOY_ENVIRONMENT`]: environment,
    [`${prefix}_DEV_ROOT_CA_PEM`]: environment === 'dev' ? process.env[rootCaVariable] ?? '' : ''
  });
}

function regionVariable(prefix, region, suffix) {
  return `${prefix}_${region}_${suffix}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function run(command, args, env = {}) {
  console.log(`\n$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: serviceRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...env
    },
    shell: process.platform === 'win32'
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function normalizeEnvironment(value) {
  const normalized = value.trim().toLowerCase();
  if (['dev', 'pre', 'live'].includes(normalized)) return normalized;
  return null;
}
