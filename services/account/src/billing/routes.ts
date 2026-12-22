import type { BillFnInstance } from "@billfn/core";
import { AuthFnError } from "authfn";
import { jsonError } from "authfn/http/envelopes";
import type { Hono } from "hono";
import { ACCOUNT_BILLING_BASE_PATH } from "./server.js";

/** Mounts the regional BillFn router on the account service. */
export function registerAccountBillingRoutes(
  app: Hono,
  getBillFn: () => Promise<BillFnInstance | null>
): void {
  app.all(`${ACCOUNT_BILLING_BASE_PATH}/*`, async (c) => {
    const billing = await getBillFn();
    if (!billing) return c.notFound();
    try {
      return await billing.router.handle(c.req.raw);
    } catch (error) {
      if (error instanceof AuthFnError) {
        return jsonError(c.req.raw, error);
      }
      throw error;
    }
  });
}
