import { get } from "svelte/store";

import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";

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
  const { userInfo, dataMode } = get(account);
  const isCloudUser =
    mode === "sync" || mode === "sync-direct" ||
    (mode === "local-only" && dataMode === UserDataMode.CLOUD);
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
