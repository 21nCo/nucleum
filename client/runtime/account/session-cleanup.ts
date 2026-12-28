import { logger } from "@nucleum/client/runtime/logging/logger";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import account from "@nucleum/client/runtime/account/account.store";
import { resolveAccountRegion } from "@nucleum/client/runtime/account/account-storage";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { postDataToParent } from "@nucleum/client/runtime/embed/embed.utils";
import { EmbedDataMessage } from "@nucleum/client/runtime/embed/embedMessage.enum";

/**
 * Signs out remotely in the region of `userInfo`, by default the account loaded
 * in this tab, and clears scoped client storage, also when that region cannot be
 * read. Does not choose application navigation.
 */
export async function signout(
  params?: { isPreventDapIdClear?: boolean },
  ctx?: string,
  userInfo = account.get()?.userInfo
) {
  logger.log({ at: "signout", context: ctx, params });
  try {
    const { authClient } = await import("@nucleum/client/runtime/account/auth");
    const region = await resolveAccountRegion(userInfo).catch(
      () => userInfo?.region
    );
    await (
      await authClient({ region })
    ).signOut({
      allSessions: false
    });
  } catch (error) {
    logger.error({ at: "authfn signout failed", error });
  }
  postDataToParent(EmbedDataMessage.ACCOUNT, {
    isLoggedIn: false
  });
  await clearLocalStorage(params);
  async function clearLocalStorage(params?: { isPreventDapIdClear?: boolean }) {
    const env = await clientStorage.get(ClientStorageKey.ENV);
    const appData = await clientStorage.get(ClientStorageKey.APP_DATA);
    const product = await clientStorage.get(ClientStorageKey.PRODUCT);
    const dapId = params?.isPreventDapIdClear
      ? await clientStorage.get(ClientStorageKey.DAP_ID)
      : undefined;
    await clientStorage.clearAll();
    if (env) await clientStorage.set(ClientStorageKey.ENV, env);
    if (product) await clientStorage.set(ClientStorageKey.PRODUCT, product);
    if (appData) await clientStorage.set(ClientStorageKey.APP_DATA, appData);
    if (dapId) await clientStorage.set(ClientStorageKey.DAP_ID, dapId);
  }
}
