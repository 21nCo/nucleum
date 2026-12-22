import {
  createCloudflareRegionLookupStore,
  type CloudflareDurableObjectNamespace,
} from '@authfn/lookup-cloudflare-do';
import { resolveAccountAuthNamespace } from '../auth/constants.js';

export { AuthFnRegionLookupDurableObject } from '@authfn/lookup-cloudflare-do';

/**
 * Creates the Workers lookup store over the `AUTHFN_REGION_LOOKUP` Durable
 * Object. Object names carry the AuthFn namespace, so every caller must use
 * the namespace the deployed Workers run with.
 */
export function createAccountCloudflareLookupStore(
  namespace: CloudflareDurableObjectNamespace,
  authNamespace = resolveAccountAuthNamespace(),
) {
  return createCloudflareRegionLookupStore(namespace, {
    objectNamePrefix: `${authNamespace}:`,
  });
}
