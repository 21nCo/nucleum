import {
  createDatafnPublicLinkAuthPlugin,
  type DatafnHttpTransportOptions
} from "@datafn/client";
import { createNucleumAuthFnTransportAuth, invalidateAuthSession } from "@nucleum/client/runtime/account/auth";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import { fetchThroughPageClose } from "./page-close-fetch";

const datafnWritePath = /\/datafn\/(mutation|transact|seed|push|reconcile)$/;

/** Lets the DataFn client queue a refused mutation through its fetch-error fallback. */
function refusedMutationFetchError(cause: unknown) {
  return Object.assign(new TypeError("DataFn fetch refused the account", { cause }), {
    code: "ACCOUNT_MISMATCH"
  });
}

/** Attaches the connection's account to DataFn writes. */
function createAccountFetch(account: string): typeof fetch {
  return (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const pathname = new URL(request?.url ?? String(input)).pathname;
    if (!datafnWritePath.test(pathname)) return fetchThroughPageClose(input, init);
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set("x-nucleum-account", account);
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
    queueRefusedMutations?: boolean;
  } = {}
): Promise<DatafnHttpTransportOptions> {
  const fetchRequest = input.account ? createAccountFetch(input.account) : fetchThroughPageClose;
  return {
    fetch: async (input, init) => {
      const response = await fetchRequest(input, init);
      if (response.status === 401) invalidateAuthSession();
      return response;
    },
    auth: await createNucleumAuthFnTransportAuth({
      plugins: input.publicLinkToken
        ? [createDatafnPublicLinkAuthPlugin(input.publicLinkToken)]
        : []
    }),
    onError: ({ endpoint, status, result }) => {
      const error = (result as { error?: unknown } | null)?.error;
      if (isAccountMismatch(error)) {
        if (input.queueRefusedMutations && endpoint === "mutation") {
          throw refusedMutationFetchError(error);
        }
        return;
      }
      logger.error({
        at: "datafn.remote.error",
        endpoint,
        status,
        result
      });
    }
  };
}
