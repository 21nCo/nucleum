import type { BillFnInstance } from "@billfn/core";
import type { Hono } from "hono";
import { ACCOUNT_BILLING_BASE_PATH } from "./server.js";

/** Mounts the regional BillFn router on the account service. */
export function registerAccountBillingRoutes(
  app: Hono,
  getBillFn: () => Promise<BillFnInstance | null>
): void {
  app.all(`${ACCOUNT_BILLING_BASE_PATH}/*`, async (c) => {
    const billing = await getBillFn();
    return billing ? billing.router.handle(c.req.raw) : c.notFound();
  });
}
