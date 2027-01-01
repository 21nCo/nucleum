import { serve } from '@hono/node-server';
import type { AuthFnMultiRegionRegionConfig } from '@authfn/multi-region';
import { createAccountTestHarness } from './harness.js';

const port = Number(process.env.ACCOUNT_MEMORY_PORT ?? 3000);
const hostname = process.env.ACCOUNT_MEMORY_HOST ?? '127.0.0.1';
const localHttpsPort = parseLocalHttpsPort(process.env.ACCOUNT_LOCAL_HTTPS_PORT);
const authority = applyLocalHttpsPort(
  process.env.ACCOUNT_MEMORY_AUTHORITY ?? `http://${hostname}:${port}`,
  localHttpsPort
);
const corsOrigins = withLocalHttpsOrigins(
  readCsv(
    process.env.ACCOUNT_CORS_ORIGINS
      ?? 'http://127.0.0.1:5050,http://localhost:5050,http://127.0.0.1:5173,http://localhost:5173'
  ),
  localHttpsPort
);

const harness = createAccountTestHarness({
  regionId: process.env.ACCOUNT_REGION_ID ?? 'useast',
  authority,
  regions: process.env.ACCOUNT_REGIONS_JSON
    ? (JSON.parse(process.env.ACCOUNT_REGIONS_JSON) as AuthFnMultiRegionRegionConfig[])
    : undefined,
  enableRateLimit: process.env.ACCOUNT_MEMORY_RATE_LIMIT === 'true',
  corsOrigins
});

const server = serve({
  fetch: harness.app.fetch,
  hostname,
  port
});

console.log('Nucleus account memory service listening');
console.log(`Allowed CORS origins configured: ${corsOrigins.length}`);

async function close() {
  await new Promise<void>((resolve, reject) => {
    server.close((error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

process.once('SIGINT', () => {
  void close().finally(() => process.exit(0));
});
process.once('SIGTERM', () => {
  void close().finally(() => process.exit(0));
});

function readCsv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseLocalHttpsPort(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === '443') {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return undefined;
  }
  return String(parsed);
}

function applyLocalHttpsPort(rawAuthority: string, localHttpsPort: string | undefined): string {
  if (!localHttpsPort) {
    return rawAuthority;
  }
  try {
    const parsed = new URL(rawAuthority);
    if (parsed.protocol === 'https:' && !parsed.port) {
      parsed.port = localHttpsPort;
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    return rawAuthority;
  }
  return rawAuthority;
}

function withLocalHttpsOrigins(origins: string[], localHttpsPort: string | undefined): string[] {
  if (!localHttpsPort) {
    return origins;
  }
  const result = new Set(origins);
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:' && !parsed.port && parsed.hostname.startsWith('local.')) {
        result.add(`${parsed.protocol}//${parsed.hostname}:${localHttpsPort}`);
      }
    } catch {
      continue;
    }
  }
  return [...result];
}
