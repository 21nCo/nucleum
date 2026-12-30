import fs from 'node:fs';
import path from 'node:path';

/**
 * What a rendered config is for: `deploy` (the default) is the full config;
 * `bundle` is a `wrangler deploy --dry-run` that only builds the Worker
 * bundles, so it leaves out the processing container image, which needs
 * Docker; `remote-preview` is `wrangler dev --remote`, which supports neither
 * Queues nor Containers, so its Workers process files in `local` mode.
 */
export const WRANGLER_CONFIG_TARGETS = ['deploy', 'bundle', 'remote-preview'];

/**
 * Writes the config to `.wrangler/wrangler.<env>.<target>.toml` (or
 * `wrangler.<env>.<target>.with-routes.toml`) and returns its path. Each
 * target has its own file, so a dry run never reads a config a concurrent
 * deploy rendered; the file is replaced by rename, so a concurrent render
 * never leaves it half written.
 */
export function renderWranglerConfig(serviceRoot, config, environment, options = {}) {
  const includeRoutes = options.includeRoutes === true;
  const target = wranglerConfigTarget(options.target);
  const outputDir = path.join(serviceRoot, '.wrangler');
  fs.mkdirSync(outputDir, { recursive: true });
  const generatedConfig = {
    ...config,
    main: toPosixPath(path.relative(outputDir, path.join(serviceRoot, config.main ?? 'dist/worker.js')))
  };
  const source = renderConfig(generatedConfig, environment, {
    includeRoutes,
    localHttpsPort: options.localHttpsPort,
    target
  });
  const suffix = includeRoutes ? `${target}.with-routes` : target;
  const outputPath = path.join(outputDir, `wrangler.${environment}.${suffix}.toml`);
  const pendingPath = `${outputPath}.${process.pid}.tmp`;
  fs.writeFileSync(pendingPath, source);
  fs.renameSync(pendingPath, outputPath);
  return outputPath;
}

export function renderConfig(config, environment, options = {}) {
  const includeRoutes = options.includeRoutes === true;
  const target = wranglerConfigTarget(options.target);
  const envConfig = readEnvironment(config, environment);
  const lines = [
    kv('name', config.workerNamePrefix ?? 'nucleus-account'),
    kv('main', config.main ?? 'dist/worker.js'),
    kv('compatibility_date', config.compatibilityDate ?? '2026-04-24'),
    array('compatibility_flags', config.compatibilityFlags ?? ['nodejs_compat']),
    kv('workers_dev', true),
    '',
    '[vars]',
    kv('NODE_ENV', 'production'),
    ''
  ];

  for (const lookupEnv of lookupEnvironments(config, environment)) {
    lines.push(...renderLookupEnvironment(config, lookupEnv), '');
  }

  for (const regionId of Object.keys(config.regions)) {
    if (!envConfig.regions[regionId]) continue;
    lines.push(
      ...renderRegionalEnvironment(config, environment, regionId, {
        includeRoutes,
        localHttpsPort: options.localHttpsPort,
        target
      }),
      ''
    );
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function routeDefinitions(config, environment, regions = Object.keys(config.regions)) {
  const envConfig = readEnvironment(config, environment);
  return regions.flatMap((regionId) => {
    const regionConfig = envConfig.regions[regionId];
    if (!regionConfig) {
      throw new Error(`Unknown ${environment} region: ${regionId}`);
    }
    return productDomains(config).map((domain) => ({
      pattern: `${accountHost(config, environment, regionId, domain)}/*`,
      script: workerName(config, environment, regionId),
      zoneName: routeZoneName(envConfig, domain),
      zoneId: envConfig.hosts?.zoneId,
      productDomain: domain
    }));
  });
}

export function missingHyperdriveIds(config, environment, regions) {
  const envConfig = readEnvironment(config, environment);
  const missing = [];
  for (const region of regions) {
    const regionConfig = envConfig.regions[region];
    if (!regionConfig) {
      missing.push(`${environment}/${region}: missing region config`);
      continue;
    }
    for (const binding of hyperdriveBindings()) {
      const configuredValue = regionConfig[binding.configKey];
      const value = resolveHyperdriveId(environment, region, configuredValue, binding.kind);
      if (isPlaceholder(value)) {
        missing.push(`${environment}/${region}/${binding.name}: set ${hyperdriveOverrideName(environment, region, configuredValue, binding.kind)} or update services/account/config/environments.json`);
      }
    }
  }
  return missing;
}

export function resolveHyperdriveId(environment, region, configuredValue, kind = 'account') {
  const overrideName = hyperdriveOverrideName(environment, region, configuredValue, kind);
  return process.env[overrideName]?.trim() || configuredValue;
}

function hyperdriveBindings() {
  return [
    { name: 'ACCOUNT_DB', configKey: 'hyperdriveId', kind: 'account' },
    { name: 'SYNC_DB', configKey: 'syncHyperdriveId', kind: 'sync' }
  ];
}

function renderLookupEnvironment(config, lookupEnv) {
  const name = lookupEnv.workerName ?? `${config.workerNamePrefix}-${lookupEnv.id}`;
  return [
    header(`env.${lookupEnv.id}`),
    kv('name', name),
    kv('workers_dev', false),
    '',
    header(`env.${lookupEnv.id}.vars`),
    kv('NODE_ENV', 'production'),
    '',
    arrayHeader(`env.${lookupEnv.id}.durable_objects.bindings`),
    kv('name', 'AUTHFN_REGION_LOOKUP'),
    kv('class_name', 'AuthFnRegionLookupDurableObject'),
    '',
    arrayHeader(`env.${lookupEnv.id}.durable_objects.bindings`),
    kv('name', 'ACCOUNT_RUNTIME_STORES'),
    kv('class_name', 'AccountRuntimeStoresDurableObject'),
    '',
    arrayHeader(`env.${lookupEnv.id}.migrations`),
    kv('tag', 'v1-authfn-region-lookup'),
    array('new_sqlite_classes', ['AuthFnRegionLookupDurableObject']),
    '',
    arrayHeader(`env.${lookupEnv.id}.migrations`),
    kv('tag', 'v2-account-runtime-stores'),
    array('new_sqlite_classes', ['AccountRuntimeStoresDurableObject'])
  ];
}

function renderRegionalEnvironment(config, environment, regionId, options) {
  const envConfig = readEnvironment(config, environment);
  if (!regionId) {
    const regionalSecret = enabledSecretNameTemplates(config, envConfig).find(
      ([, template]) => usesRegionalSecretName(template)
    );
    if (regionalSecret) {
      throw new Error(`${environment}: ${regionalSecret[0]} requires a region`);
    }
  }
  const regionConfig = envConfig.regions[regionId];
  const wranglerEnv = regionConfig.wranglerEnv;
  const region = config.regions[regionId];
  const regionRecords = Object.keys(config.regions).flatMap((id) =>
    productDomains(config).map((domain) => ({
      regionId: id,
      authority: accountAuthority(config, environment, id, domain, options),
      hosts: [accountHost(config, environment, id, domain)],
      domain: cookieDomain(envConfig, domain),
      cookie: { domain: cookieDomain(envConfig, domain) }
    }))
  );
  const totpEnrollment = totpEnrollmentSettings(config, environment);
  const corsOrigins = webOrigins(config, environment, envConfig, options);
  const oauthReturnTo = [...corsOrigins, ...(config.nativeOAuthSchemes ?? [])];
  const oauthRedirectUris = ['google', 'apple'].map((provider) => [
    provider,
    Object.keys(config.regions)
      .flatMap((id) =>
        productDomains(config).map((domain) =>
          `${accountAuthority(config, environment, id, domain, options)}/auth/social/callback/${provider}`
        )
      )
      .join(',')
  ]);

  const lines = [
    header(`env.${wranglerEnv}`),
    kv('name', workerName(config, environment, regionId)),
    kv('workers_dev', envConfig.workersDev),
    '',
    header(`env.${wranglerEnv}.vars`),
    kv('NODE_ENV', 'production'),
    kv('AUTHFN_DEBUG_ERRORS', 'false'),
    kv('AUTHFN_OAUTH_DEBUG', 'false'),
    kv('AUTHFN_NAMESPACE', config.namespace),
    kv('AUTHFN_CACHE_PREFIX', envConfig.cachePrefix),
    kv('AUTHFN_COOKIE_PREFIX', envConfig.cookiePrefix ?? config.cookiePrefix),
    kv('AUTHFN_COOKIE_SECURE', 'true'),
    kv('AUTHFN_TOTP_ENROLLMENT_OPEN', String(totpEnrollment.open)),
    kv('AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS', totpEnrollment.testAccountIds.join(',')),
    kv('ACCOUNT_LATENCY_DEBUG', String(envConfig.latencyDebug === true)),
    ...((envConfig.debugSinkUrl ?? config.debugSinkUrl) ? [kv('DEBUG_SINK_URL', envConfig.debugSinkUrl ?? config.debugSinkUrl)] : []),
    kv('ACCOUNT_REGION_ID', regionId),
    kv('BILLFN_ENABLED', String(envConfig.billingEnabled !== false)),
    kv('BILLFN_REGION', regionId),
    kv('BILLFN_DODO_ENVIRONMENT', environment === 'live' && envConfig.billfnDodoEnvironment === 'live_mode' ? 'live_mode' : 'test_mode'),
    kv('DATAFN_OPENSEARCH_INDEX_PREFIX', `nucleum_${environment}_${regionId}`),
    kv('ACCOUNT_AUTHORITY', accountAuthority(config, environment, regionId, config.accountDomain, options)),
    kv('ACCOUNT_COOKIE_DOMAIN', cookieDomain(envConfig, config.accountDomain)),
    kv('ACCOUNT_CORS_ORIGINS', corsOrigins.join(',')),
    kv('ACCOUNT_REGIONS_JSON', JSON.stringify(regionRecords)),
    kv('ACCOUNT_EMAIL_FROM', config.emailFrom)
  ];
  if (interfacesRoutedByEdge(envConfig)) {
    lines.push(kv('ACCOUNT_INTERFACES_ROUTING', 'gateway'));
  }
  if (envConfig.filefnR2Bucket) {
    lines.push(kv('FILEFN_R2_BUCKET', fileFnR2Bucket(envConfig, regionId)));
  }
  const configuredMode = fileProcessingMode(config, environment);
  const processingMode = options.target === 'remote-preview' ? 'local' : configuredMode;
  lines.push(kv('FILEFN_PROCESSING_MODE', processingMode));
  const databaseRootCa = processingMode === 'local' ? undefined : fileProcessingDatabaseRootCa(environment, regionId);
  if (databaseRootCa) {
    lines.push(kv('FILEFN_PROCESSING_DEPLOY_ENVIRONMENT', environment));
    lines.push(kv('FILEFN_PROCESSING_DATABASE_ROOT_CA_PEM', databaseRootCa));
  }

  for (const [provider, redirectUris] of oauthRedirectUris) {
    lines.push(kv(`${provider.toUpperCase()}_OAUTH_REDIRECT_URIS`, redirectUris));
    lines.push(kv(`${provider.toUpperCase()}_OAUTH_RETURN_TO`, oauthReturnTo.join(',')));
  }

  lines.push('');
  if (region.placementRegion) {
    lines.push(header(`env.${wranglerEnv}.placement`));
    lines.push(kv('mode', 'targeted'));
    lines.push(kv('region', region.placementRegion));
    lines.push('');
  }

  if (options.includeRoutes) {
    for (const domain of productDomains(config)) {
      lines.push(arrayHeader(`env.${wranglerEnv}.routes`));
      lines.push(kv('pattern', `${accountHost(config, environment, regionId, domain)}/*`));
      lines.push(kv('zone_name', routeZoneName(envConfig, domain)));
      lines.push('');
    }
  }

  for (const binding of hyperdriveBindings()) {
    lines.push(arrayHeader(`env.${wranglerEnv}.hyperdrive`));
    lines.push(kv('binding', binding.name));
    lines.push(kv('id', resolveHyperdriveId(environment, regionId, regionConfig[binding.configKey], binding.kind)));
    lines.push('');
  }
  lines.push(arrayHeader(`env.${wranglerEnv}.kv_namespaces`));
  lines.push(kv('binding', 'ACCOUNT_CACHE'));
  lines.push(kv('id', envConfig.cacheKvNamespaceId));
  lines.push(kv('remote', true));
  lines.push('');
  lines.push(arrayHeader(`env.${wranglerEnv}.durable_objects.bindings`));
  lines.push(kv('name', 'AUTHFN_REGION_LOOKUP'));
  lines.push(kv('class_name', 'AuthFnRegionLookupDurableObject'));
  lines.push(kv('script_name', envConfig.lookupWorkerName));
  lines.push('');
  lines.push(arrayHeader(`env.${wranglerEnv}.durable_objects.bindings`));
  lines.push(kv('name', 'ACCOUNT_RUNTIME_STORES'));
  lines.push(kv('class_name', 'AccountRuntimeStoresDurableObject'));
  lines.push(kv('script_name', envConfig.lookupWorkerName));
  const secretsStoreBindings = secretStoreBindingsForEnvironment(config, environment, regionId);
  for (const binding of secretsStoreBindings) {
    lines.push('');
    lines.push(arrayHeader(`env.${wranglerEnv}.secrets_store_secrets`));
    lines.push(kv('binding', binding.binding));
    lines.push(kv('store_id', binding.storeId));
    lines.push(kv('secret_name', binding.secretName));
  }
  lines.push('');
  lines.push(header(`env.${wranglerEnv}.triggers`));
  lines.push(array('crons', [FILE_CLEANUP_CRON]));
  if (processingMode !== 'local') {
    lines.push('', ...renderFileProcessing(config, environment, regionId, wranglerEnv, options.target !== 'bundle'));
  }
  return lines;
}

/** Hourly cron that runs the expired upload session and file deletion cleanup. */
export const FILE_CLEANUP_CRON = '0 * * * *';

function wranglerConfigTarget(target = 'deploy') {
  if (!WRANGLER_CONFIG_TARGETS.includes(target)) {
    throw new Error(`Wrangler config target must be one of ${WRANGLER_CONFIG_TARGETS.join(', ')}, got ${JSON.stringify(target)}`);
  }
  return target;
}

/** File processing modes an environment's `fileProcessingMode` may name. */
export const FILE_PROCESSING_MODES = ['local', 'remote', 'both'];

/**
 * Queue consumer settings for the processing container: one job per batch,
 * at most as many at once as the container runs
 * (`FILEFN_CONTAINER_MAX_CONCURRENT_JOBS` in services/file-processing/Dockerfile),
 * and as many redeliveries as the container's `FILEFN_PROCESSING_MAX_RETRIES`.
 */
export const FILE_PROCESSING_CONSUMER = Object.freeze({
  maxBatchSize: 1,
  maxConcurrency: 2,
  maxRetries: 3,
  retryDelaySeconds: 30
});

/**
 * Processing container image and build context, relative to the generated
 * config in `services/account/.wrangler/`. The context is the repository
 * root so the image can copy the account service's FileFn schema.
 */
export const FILE_PROCESSING_IMAGE = '../../file-processing/Dockerfile';
export const FILE_PROCESSING_IMAGE_BUILD_CONTEXT = '../../..';

/**
 * The environment's `fileProcessingMode`: `local` (on the device, the default
 * when unset), `remote` (the region's queue and processing container) or
 * `both`. Any other value throws.
 */
export function fileProcessingMode(config, environment) {
  const mode = readEnvironment(config, environment).fileProcessingMode ?? 'local';
  if (!FILE_PROCESSING_MODES.includes(mode)) {
    throw new Error(`${environment}: fileProcessingMode must be one of ${FILE_PROCESSING_MODES.join(', ')}, got ${JSON.stringify(mode)}`);
  }
  return mode;
}

/**
 * The settings for who may enroll an authenticator in an environment: everyone when
 * `totpEnrollmentOpen` is true, otherwise only the accounts whose IDs
 * `totpEnrollmentTestAccountIds` lists. They are only rendered as Worker variables
 * and do not restrict enrollment until TIDY-999 enforces them. Unset settings mean
 * restricted with no test accounts. Any other `totpEnrollmentOpen` value throws,
 * and so does an entry that is not a plain account ID, such as an email address.
 */
export function totpEnrollmentSettings(config, environment) {
  const { totpEnrollmentOpen: open = false, totpEnrollmentTestAccountIds: testAccountIds = [] } =
    readEnvironment(config, environment);
  if (typeof open !== 'boolean') {
    throw new Error(`${environment}: totpEnrollmentOpen must be true or false, got ${JSON.stringify(open)}`);
  }
  if (!Array.isArray(testAccountIds) || !testAccountIds.every((id) => typeof id === 'string' && /^[\w-]+$/.test(id))) {
    throw new Error(`${environment}: totpEnrollmentTestAccountIds must be a list of account IDs`);
  }
  return { open, testAccountIds };
}

/** Names of a region's processing queue and its dead-letter queue. */
export function fileProcessingQueueNames(config, environment, regionId) {
  const queue = `${workerName(config, environment, regionId)}-file-processing`;
  return { queue, deadLetterQueue: `${queue}-dlq` };
}

/**
 * A region's remote processing: the queue producer FileFn enqueues jobs on,
 * the consumer that forwards them to the container, the container and its
 * Durable Object, and the Secrets Store binding of the region's FileFn
 * database URL the container connects to. Without `includeContainerImage`
 * the container's image entry is left out, so nothing builds it.
 */
function renderFileProcessing(config, environment, regionId, wranglerEnv, includeContainerImage) {
  const { queue, deadLetterQueue } = fileProcessingQueueNames(config, environment, regionId);
  const consumer = FILE_PROCESSING_CONSUMER;
  const lines = [
    arrayHeader(`env.${wranglerEnv}.queues.producers`),
    kv('binding', 'FILEFN_PROCESSING_QUEUE'),
    kv('queue', queue),
    '',
    arrayHeader(`env.${wranglerEnv}.queues.consumers`),
    kv('queue', queue),
    number('max_batch_size', consumer.maxBatchSize),
    number('max_concurrency', consumer.maxConcurrency),
    number('max_retries', consumer.maxRetries),
    number('retry_delay', consumer.retryDelaySeconds),
    kv('dead_letter_queue', deadLetterQueue),
    '',
    ...(includeContainerImage
      ? [
          arrayHeader(`env.${wranglerEnv}.containers`),
          kv('class_name', 'FileProcessingContainer'),
          kv('image', FILE_PROCESSING_IMAGE),
          kv('image_build_context', FILE_PROCESSING_IMAGE_BUILD_CONTEXT),
          number('max_instances', 1),
          kv('instance_type', 'standard-1'),
          ''
        ]
      : []),
    arrayHeader(`env.${wranglerEnv}.durable_objects.bindings`),
    kv('name', 'FILEFN_PROCESSING_CONTAINER'),
    kv('class_name', 'FileProcessingContainer'),
    '',
    arrayHeader(`env.${wranglerEnv}.migrations`),
    kv('tag', 'v1-file-processing-container'),
    array('new_sqlite_classes', ['FileProcessingContainer'])
  ];
  const storeId = resolveSecretsStoreId(config, environment);
  if (storeId) {
    lines.push(
      '',
      arrayHeader(`env.${wranglerEnv}.secrets_store_secrets`),
      kv('binding', 'FILEFN_PROCESSING_DATABASE_URL'),
      kv('store_id', storeId),
      kv('secret_name', fileProcessingDatabaseSecretName(environment, regionId))
    );
  }
  return lines;
}

/**
 * Secrets Store name of a region's FileFn database URL for the processing
 * container: the regional Postgres the account Worker reaches through
 * Hyperdrive, which the container connects to directly.
 */
export function fileProcessingDatabaseSecretName(environment, regionId) {
  return `NUCLEUS_ACCOUNT_${environment}_${regionId}_FILEFN_PROCESSING_DATABASE_URL`.toUpperCase();
}

/**
 * The certificate authority pinned for a dev region's Postgres instance, which
 * holds both its account and its DataFn database, with the FileFn tables
 * (`AUTHFN_<REGION>_ROOT_CA_PEM`, which the dev migrations use too), or
 * undefined when it is unset or the environment is not `dev`.
 */
function fileProcessingDatabaseRootCa(environment, regionId) {
  if (environment !== 'dev') return undefined;
  return process.env[regionVariable('AUTHFN', regionId, 'ROOT_CA_PEM')]?.trim() || undefined;
}

/** The deploy variable that holds a region's database setting, such as `AUTHFN_INSOUTH_DATABASE_URL`. */
export function regionVariable(prefix, region, suffix) {
  return `${prefix}_${region}_${suffix}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

/**
 * Resolves the Secrets Store ID for an environment.
 *
 * Environments in a different Cloudflare account than the shared store (dev and
 * local live in the 21n-dev account) set `secretsStoreId` and, optionally,
 * `secretsStoreIdEnv` naming an environment variable that overrides it. The
 * top-level `secretsStore.storeId` remains the default for pre/live.
 */
export function resolveSecretsStoreId(config, environment) {
  const envConfig = readEnvironment(config, environment);
  const override = envConfig.secretsStoreIdEnv ? process.env[envConfig.secretsStoreIdEnv]?.trim() : undefined;
  return override || envConfig.secretsStoreId || config.secretsStore?.storeId;
}

/**
 * Returns a human-readable error when the environment's resolved Secrets Store
 * ID (after the `secretsStoreIdEnv` override) is missing or a `REPLACE_WITH_*`
 * placeholder, or null when the ID is usable or the environment has no secrets.
 */
export function missingSecretsStoreId(config, environment) {
  const envConfig = readEnvironment(config, environment);
  const storeId = resolveSecretsStoreId(config, environment);
  if (Object.keys(secretNameTemplates(config, envConfig)).length === 0) return null;
  if (!isPlaceholder(storeId)) return null;
  const hint = envConfig.secretsStoreIdEnv ? `set ${envConfig.secretsStoreIdEnv} or ` : '';
  return `${environment}: ${hint}replace secretsStoreId (${storeId ?? 'missing'}) in services/account/config/environments.json`;
}

/**
 * Secrets Store bindings for an environment. Bindings listed in the
 * environment's `omitSecretsStoreBindings` are left out (for optional secrets
 * that do not exist in that environment's store yet, e.g. OpenSearch in dev).
 * Without a region, bindings whose templates contain `{REGION}` are also left
 * out, so the environment-wide sync script only handles shared names.
 */
export function secretStoreBindingsForEnvironment(config, environment, regionId = '') {
  const envConfig = readEnvironment(config, environment);
  const storeId = resolveSecretsStoreId(config, environment);
  const names = enabledSecretNameTemplates(config, envConfig);
  if (!storeId) return [];
  return names
    .filter(([, template]) => regionId || !usesRegionalSecretName(template))
    .map(([binding, template]) => ({
      binding,
      storeId,
      secretName: renderSecretName(template, environment, regionId)
    }));
}

function enabledSecretNameTemplates(config, envConfig) {
  const omitted = new Set(envConfig.omitSecretsStoreBindings ?? []);
  return Object.entries(secretNameTemplates(config, envConfig))
    .filter(([binding]) => !omitted.has(binding));
}

/** Secret name templates by binding: the configured ones, and the routing keyring in gateway mode. */
function secretNameTemplates(config, envConfig) {
  return {
    ...config.secretsStore?.names,
    ...(interfacesRoutedByEdge(envConfig) ? { [INTERFACES_ROUTING_KEYRING]: INTERFACES_ROUTING_SECRET } : {})
  };
}

/** Worker binding of the keyring the interfaces edge signs routing assertions with. */
export const INTERFACES_ROUTING_KEYRING = 'INTERFACES_ROUTING_KEYRING';

const INTERFACES_ROUTING_SECRET = `NUCLEUS_ACCOUNT_{ENV}_${INTERFACES_ROUTING_KEYRING}`;

/** Secrets Store name of the environment's routing keyring, shared by the edge and every region. */
export function interfacesRoutingSecretName(environment) {
  return renderSecretName(INTERFACES_ROUTING_SECRET, environment);
}

/**
 * Whether the environment's regions serve `/mcp` and `/v1` only through the
 * interfaces edge: its `interfacesRouting` is `gateway`, not `direct` (the
 * default). Any other value throws.
 */
function interfacesRoutedByEdge(envConfig) {
  const { interfacesRouting: routing = 'direct' } = envConfig;
  if (routing !== 'direct' && routing !== 'gateway') {
    throw new Error(`interfacesRouting must be direct or gateway, got ${JSON.stringify(routing)}`);
  }
  return routing === 'gateway';
}

/**
 * The environment's FileFn R2 bucket for a region: `filefnR2Bucket` with
 * `{region}` replaced, so every regional Worker writes to its own bucket.
 */
function fileFnR2Bucket(envConfig, regionId) {
  return String(envConfig.filefnR2Bucket).replaceAll('{region}', regionId);
}

const SECRET_REGION_TOKEN = '{REGION}';

function usesRegionalSecretName(template) {
  return String(template).includes(SECRET_REGION_TOKEN);
}

function renderSecretName(template, environment, regionId = '') {
  const name = String(template).replaceAll('{ENV}', environment.toUpperCase());
  return regionId ? name.replaceAll(SECRET_REGION_TOKEN, regionId.toUpperCase()) : name;
}

function lookupEnvironments(config, selectedEnvironment) {
  const selected = readEnvironment(config, selectedEnvironment);
  const entries = new Map();
  for (const [environment, envConfig] of Object.entries(config.environments)) {
    if (environment !== selectedEnvironment && envConfig.lookupWorkerEnv !== selected.lookupWorkerEnv) {
      continue;
    }
    entries.set(envConfig.lookupWorkerEnv, {
      id: envConfig.lookupWorkerEnv,
      workerName: envConfig.lookupWorkerName
    });
  }
  return [...entries.values()];
}

function resolveLocalHttpsPort(environment, options = {}) {
  if (environment !== 'local') {
    return undefined;
  }
  const raw = options?.localHttpsPort ?? process.env.ACCOUNT_LOCAL_HTTPS_PORT;
  const trimmed = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!trimmed || trimmed === '443') {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return undefined;
  }
  return String(parsed);
}

/**
 * Browser origins of the local product hosts on ports 443 and 8443, plus the
 * given custom local HTTPS port.
 */
export function localBrowserOrigins(config, localHttpsPort) {
  const hosts = productDomains(config).map((domain) => webHost(config, config.environments.local, domain));
  const ports = new Set(['443', '8443', ...(localHttpsPort ? [localHttpsPort] : [])]);
  return [...ports].flatMap((port) => {
    const suffix = port === '443' ? '' : `:${port}`;
    return hosts.map((host) => `https://${host}${suffix}`);
  });
}

/** The browser origins an environment's account Workers and interfaces edge allow. */
export function webOrigins(config, environment, envConfig = readEnvironment(config, environment), options = {}) {
  const origins = environment === 'local'
    ? localBrowserOrigins(config, resolveLocalHttpsPort(environment, options))
    : productDomains(config).map((domain) => `https://${webHost(config, envConfig, domain)}`);
  if (envConfig.includeLocalWebOrigins && environment !== 'local') {
    origins.push(
      ...productDomains(config).flatMap((domain) => [
        `https://local.${domain}`,
        `https://local.${domain}:8443`
      ])
    );
  }
  origins.push('tauri://localhost');
  return origins;
}

function webHost(config, envConfig, domain) {
  if (envConfig.hosts?.web) {
    return renderHostTemplate(envConfig.hosts.web, { product: productIdForDomain(config, domain), domain });
  }
  return `${envConfig.webSubdomain}.${domain}`;
}

function productIdForDomain(config, domain) {
  const entry = Object.entries(config.productDomains ?? {}).find(([, value]) => value === domain);
  if (entry) return entry[0];
  return domain.split('.')[0];
}

function renderHostTemplate(template, values) {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value ?? '')),
    template
  );
}

/** The Cloudflare zone of a domain's routes: the environment's own zone, or else the domain itself. */
export function routeZoneName(envConfig, domain) {
  return envConfig.hosts?.zoneName ?? domain;
}

function productDomains(config) {
  return Array.from(new Set(Object.values(config.productDomains ?? { default: config.accountDomain }).filter(Boolean)));
}

/** The origin of a region's account host for a product domain; the interfaces edge forwards to it. */
export function accountAuthority(config, environment, regionId, domain = config.accountDomain, options = {}) {
  const localHttpsPort = resolveLocalHttpsPort(environment, options);
  const portSuffix = localHttpsPort ? `:${localHttpsPort}` : '';
  return `https://${accountHost(config, environment, regionId, domain)}${portSuffix}`;
}

function accountHost(config, environment, regionId, domain = config.accountDomain) {
  const envConfig = readEnvironment(config, environment);
  if (envConfig.hosts?.account) {
    return renderHostTemplate(envConfig.hosts.account, {
      product: productIdForDomain(config, domain),
      region: regionId,
      env: environment,
      domain
    });
  }
  const suffix = envConfig.urlSegment ? `-${envConfig.urlSegment}` : '';
  return `account-${regionId}${suffix}.${domain}`;
}

/**
 * Cookie domain for a product's account hosts. Defaults to the product domain
 * (e.g. `.nucleum.app`); environments whose hosts live on a shared zone (dev on
 * `*.21n.dev`) override it with `cookieDomain`.
 */
function cookieDomain(envConfig, domain) {
  const value = envConfig.cookieDomain ?? domain;
  return `.${value.replace(/^\./, '')}`;
}

/** The script name of a region's account Worker; the interfaces edge binds to it. */
export function workerName(config, environment, regionId) {
  return `${config.workerNamePrefix}-${environment}-${regionId}`;
}

function readEnvironment(config, environment) {
  const envConfig = config.environments[environment];
  if (!envConfig) {
    throw new Error(`Unknown account service environment: ${environment}`);
  }
  return envConfig;
}

function hyperdriveOverrideName(environment, region, configuredValue, kind = 'account') {
  if (configuredValue?.startsWith('TODO_') || configuredValue?.startsWith('REPLACE_')) {
    return configuredValue;
  }
  const suffix = kind === 'sync' ? '_SYNC' : '';
  return `ACCOUNT_${environment}_${region}${suffix}_HYPERDRIVE_ID`
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
}

function isPlaceholder(value) {
  return !value || value.startsWith('TODO_') || value.startsWith('REPLACE_');
}

function header(name) {
  return `[${name}]`;
}

function arrayHeader(name) {
  return `[[${name}]]`;
}

function kv(key, value) {
  if (typeof value === 'boolean') return `${key} = ${value}`;
  return `${key} = ${JSON.stringify(String(value))}`;
}

function number(key, value) {
  return `${key} = ${Number(value)}`;
}

function array(key, values) {
  return `${key} = [${values.map((value) => JSON.stringify(String(value))).join(', ')}]`;
}

function toPosixPath(value) {
  return value.split(path.sep).join('/');
}
