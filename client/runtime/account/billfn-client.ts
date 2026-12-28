import { createBillFnClient, type BillFnClient } from "@billfn/client";
import {
  createAccountSessionRequestPolicy,
  invalidateAuthSession
} from "@nucleum/client/runtime/account/auth";
import {
  mapEntitlementsToUserPlan,
  type EntitledUserPlan
} from "@nucleum/client/runtime/account/billfn-plan";
import { resolveAccountBaseUrl } from "@nucleum/client/runtime/account/network";
import { logger } from "@nucleum/client/runtime/logging/logger";

/**
 * Result of reading the account's plan. `resolved` without a plan means the
 * server says the account has none; `unavailable` means the plan is unknown,
 * including when there is no session.
 */
export type EntitledPlanRead =
  | { status: "resolved"; plan: EntitledUserPlan | undefined }
  | { status: "unavailable"; error: unknown };

/** Returns the BillFn routes under the account authority for a region. */
export function resolveBillFnBaseUrl(region: string): string {
  return `${resolveAccountBaseUrl(region).replace(/\/$/, "")}/billfn`;
}

/**
 * Creates the BillFn client for the account's home region, authenticated by the
 * AuthFn session. Bearer sessions send only their token, without cookies, so a
 * coexisting cookie session cannot take precedence; cookie sessions add their
 * CSRF token to mutations.
 */
export async function createNucleumBillFnClient(
  region: string
): Promise<BillFnClient> {
  const { credentials, getRequestHeaders } =
    await createAccountSessionRequestPolicy(region);
  return createBillFnClient({
    baseUrl: resolveBillFnBaseUrl(region),
    credentials,
    fetch: async (input, init) => {
      const response = await fetch(input, { ...init, headers: await getRequestHeaders(init) });
      if (response.status === 401) invalidateAuthSession();
      return response;
    }
  });
}

/** Reads the signed-in account's plan from BillFn in its home region. */
export async function readEntitledPlan(
  region: string
): Promise<EntitledPlanRead> {
  try {
    const client = await createNucleumBillFnClient(region);
    const [entitlements, catalog] = await Promise.all([
      client.getEntitlements(),
      client.getCatalog()
    ]);
    if (!entitlements.ok) return reportUnavailable(entitlements.error);
    if (!catalog.ok) return reportUnavailable(catalog.error);
    return {
      status: "resolved",
      plan: mapEntitlementsToUserPlan(entitlements.data, catalog.data)
    };
  } catch (error) {
    return reportUnavailable(error);
  }
}

function reportUnavailable(error: unknown): EntitledPlanRead {
  logger.error({ at: "readEntitledPlan", error });
  return { status: "unavailable", error };
}
