import { resolveStoredUserInformation } from "@nucleum/client/runtime/account/account-storage";
import { resolveDatafnNamespace } from "@nucleum/datafn/runtime-policy";
import { getBrowserStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";

/** Namespaces this window found signed in on this device. */
const signedInBefore = new Set<string>();

/**
 * Whether the namespace is no longer signed in on this device, which a sign-out in
 * any window causes. False where the browser never stored it, as in the extension.
 */
export function isSignedOut(namespace: string) {
  const storage = getBrowserStorage("localStorage");
  const stored = storage?.getItem(ClientStorageKey.USER_INFO) ?? null;
  const userInfo = resolveStoredUserInformation(stored);
  if (!userInfo) return signedInBefore.has(namespace);
  const signedIn = resolveDatafnNamespace({ account: { userInfo }, dapId: "" });
  signedInBefore.add(signedIn);
  return signedIn !== namespace;
}
