import type { BillFnInstance } from "@billfn/core";
import { createRouteContext, PayloadTooLargeError } from "@superfunctions/http";
import { AuthFnError } from "authfn";
import { jsonError } from "authfn/http/envelopes";
import type { Hono } from "hono";
import { ACCOUNT_BILLING_BASE_PATH } from "./server.js";

/** The largest provider webhook body the account service buffers for signature verification. */
export const MAX_BILLING_WEBHOOK_BYTES = 262_144;

const WEBHOOK_ROUTE_PATH = "/webhooks/:provider";

/** Mounts the regional BillFn router on the account service. */
export function registerAccountBillingRoutes(
  app: Hono,
  getBillFn: () => Promise<BillFnInstance | null>
): void {
  app.all(`${ACCOUNT_BILLING_BASE_PATH}/*`, async (c) => {
    const billing = await getBillFn();
    if (!billing) return c.notFound();
    try {
      const { method, url } = c.req.raw;
      const matched = billing.router.match(method, new URL(url).pathname);
      return await billing.router.handle(
        matched?.route.path === WEBHOOK_ROUTE_PATH ? await boundWebhookRequest(c.req.raw) : c.req.raw
      );
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return webhookTooLarge();
      }
      if (error instanceof AuthFnError) {
        return jsonError(c.req.raw, error);
      }
      throw error;
    }
  });
}

/**
 * Reads an unauthenticated webhook body through the shared bounded reader and
 * returns a request carrying the same text, which BillFn verifies against the
 * provider signature.
 */
async function boundWebhookRequest(request: Request): Promise<Request> {
  const body = await createRouteContext(request, {}, { maxBodyBytes: MAX_BILLING_WEBHOOK_BYTES }).text();
  return new Request(request.url, { method: request.method, headers: request.headers, body });
}

/** The 413 answer, in BillFn's error envelope, to a webhook body over the limit. */
function webhookTooLarge(): Response {
  const error = {
    code: "BILLFN_PAYLOAD_TOO_LARGE",
    message: `The webhook body may hold at most ${MAX_BILLING_WEBHOOK_BYTES} bytes`,
    status: 413,
    retryable: false
  };
  return Response.json({ ok: false, error }, { status: error.status });
}
