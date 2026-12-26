import {
  createDatafnPublicLinkAuthPlugin,
  type DatafnHttpTransportOptions
} from "@datafn/client";
import { createNucleumAuthFnTransportAuth } from "@nucleum/client/runtime/account/auth";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resolveBoundAccount } from "./account-bound-saves";
import { fetchThroughPageClose } from "./page-close-fetch";

const PAGE_LIST_ID = `kv:${Resource.navigatorHistory}`;

/** Whether a request changes the page list, on its own or together with other records. */
function isPageListSave(input: RequestInfo | URL, body: unknown) {
  if (
    !/\/(mutation|push)$/.test(String(input)) ||
    typeof body !== "string" ||
    !body.includes(PAGE_LIST_ID)
  )
    return false;
  const sent = JSON.parse(body);
  const changes: { id?: string }[] = sent.mutations ?? [sent].flat();
  return changes.some(({ id }) => id === PAGE_LIST_ID);
}

/** Sends DataFn requests, naming the account of a bound save or of the page list. */
function createAccountFetch(account: string): typeof fetch {
  return (input, init) => {
    const bound = resolveBoundAccount(init?.body);
    if (!bound && !isPageListSave(input, init?.body)) {
      return fetchThroughPageClose(input, init);
    }
    const headers = new Headers(init?.headers);
    headers.set("x-nucleum-account", bound ?? account);
    return fetchThroughPageClose(input, { ...init, headers });
  };
}

/**
 * Builds authenticated DataFn HTTP transport options. `account` is the user
 * namespace the connection is made for.
 */
export async function createNucleumDatafnHttpOptions(
  input: {
    publicLinkToken?: string;
    account?: string;
  } = {}
): Promise<DatafnHttpTransportOptions> {
  return {
    fetch: input.account
      ? createAccountFetch(input.account)
      : fetchThroughPageClose,
    auth: await createNucleumAuthFnTransportAuth({
      plugins: input.publicLinkToken
        ? [createDatafnPublicLinkAuthPlugin(input.publicLinkToken)]
        : []
    }),
    onError: ({ endpoint, status, result }) => {
      if (isAccountMismatch((result as { error?: unknown } | null)?.error))
        return;
      logger.error({
        at: "datafn.remote.error",
        endpoint,
        status,
        result
      });
    }
  };
}
