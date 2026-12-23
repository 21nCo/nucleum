import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Returns the path of the account service's Wrangler CLI script. Wrangler does
 * not export its bin file, so the path comes from its exported manifest.
 */
export function resolveWranglerBin() {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve('wrangler/package.json');
  return path.join(path.dirname(manifestPath), require(manifestPath).bin.wrangler);
}
