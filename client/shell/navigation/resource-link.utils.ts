import { copyToClipboard } from "@21n/shared-utils/clipboard";
import { resolveLaunchHost } from "@nucleum/client/runtime/launch-context";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";

function resolveLinkForResource(resource: string) {
  const scheme = window.location.protocol === "http:" ? "http://" : "https://";
  return (
    scheme +
    resolveLaunchHost().replace(/^https?:\/\//, "") +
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
