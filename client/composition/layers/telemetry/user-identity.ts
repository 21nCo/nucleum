import { get } from "svelte/store";

import account from "@nucleum/client/runtime/account/account.store";

import context from "@nucleum/client/runtime/context.store";

import { setPosthogUserIdentity } from "@nucleum/client/runtime/telemetry/posthog";

import { nucleumDatafnStatus } from "@nucleum/datafn/datafn.store";

/**
 * Identifies a cloud user for analytics after application data
 * initialization, and returns the release that ends that account context.
 */
export function initializeUserConfig(): () => void {
  console.time("initializeUserConfig");
  const isLiteMode = get(context).isSheet;
  const mode = get(nucleumDatafnStatus).nucleumMode;
  const userInfo = get(account).userInfo;
  const isCloudUser = mode === "sync" || mode === "sync-direct";
  const release =
    isCloudUser && !isLiteMode && userInfo
      ? setPosthogUserIdentity({
          id: userInfo.id,
          properties: { region: userInfo.region }
        })
      : () => {};
  console.timeEnd("initializeUserConfig");
  return release;
}
