import { accountSettings } from '../../../tools/devroll-addresses.mjs';

/**
 * Wrangler arguments that give a local account Worker the addresses of the
 * checkout Devroll runs it for. Empty outside Devroll, where the Worker keeps
 * the hosts of its rendered config.
 */
export function workerAddressArguments(env) {
  if (!env.DEVFN_INSTANCE_ID) return [];
  return Object.entries(accountSettings(env)).flatMap(([name, value]) => ['--var', `${name}:${value}`]);
}
