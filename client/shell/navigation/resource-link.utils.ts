import { copyToClipboard } from "@21n/shared-utils/clipboard";
import { resolveNativeConfigUrl } from "@nucleum/client/runtime/account/network";
import { resolveLaunchHost } from "@nucleum/client/runtime/launch-context";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";

function resolveLinkOrigin() {
  const { protocol, host } = window.location;
  if (protocol === "http:" || protocol === "https:") {
    return `${protocol}//${host}`;
  }
  return (
    resolveNativeConfigUrl("webOrigin")?.origin ??
    `https://${resolveLaunchHost().replace(/^https?:\/\//, "")}`
  );
}

function resolveLinkForResource(resource: string) {
  return (
    resolveLinkOrigin() +
    "/?" +
    new URLSearchParams({
      [AccessMode.PAGE]: resource,
      [AppSearchParam.MAX]: "true"
    }).toString()
  );
}

/**
 * Copies the resource URL with the page's own scheme, or https in packaged apps
 * and extensions; the promise rejects when the browser refuses the copy.
 */
export async function copyResourceLinkToClipboard(
  id: IRecordId
): Promise<void> {
  await copyToClipboard(resolveLinkForResource(id.toString()));
}
