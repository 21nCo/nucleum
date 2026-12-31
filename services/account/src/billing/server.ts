import { createStaticAdminKeyAuthorizer } from "@authfn/admin";
import {
  createBillFn,
  createBillFnError,
  getSchema,
  type BillableSubject,
  type BillFnCatalog,
  type BillFnInstance,
  type BillFnProviderAdapter
} from "@billfn/core";
import { createDodoProvider } from "@billfn/provider-dodo";
import type { Logger } from "@logfn/core";
import { readBearerToken } from "@mcpfn/auth";
import { wrapWithSchema, type Adapter } from "@superfunctions/db";
import { createRouteContext, PayloadTooLargeError } from "@superfunctions/http";
import { AuthFnError } from "authfn";
import { jsonError } from "authfn/http/envelopes";
import {
  resolveAccountFullAccessActor,
  type AccountFullAccessAuth
} from "../auth/full-access-session.js";
import { createBillingCatalog, isSoldToNewCustomers } from "./catalog/catalog.js";

/** HTTP mount point for the regional BillFn instance. */
export const ACCOUNT_BILLING_BASE_PATH = "/billfn";

const BILLING_NAMESPACE = "billfn";
const CHECKOUT_ROUTE_PATH = "/checkouts";
const MAX_CHECKOUT_BODY_BYTES = 16_384;
const REFUND_ROUTE_PATH = "/subscriptions/refund";
const CHANGE_ROUTE_PATH = "/subscriptions/change";
const REFUSED_CAPABILITIES = new Set(["checkout.create", "subscription.refund", "subscription.change"]);
const STATUS_ROUTE_PATH = "/status";
const PROVIDER_UNSUPPORTED_STATUS = 501;

/** Billing dependencies for one regional account service. */
export interface CreateAccountBillFnInput {
  auth: AccountFullAccessAuth;
  database: Adapter;
  regionId: string;
  env: Record<string, string | undefined>;
  logger: Logger;
}

/**
 * Reports whether BillFn routes are enabled for this runtime environment.
 * Environments that share live regional databases with test-mode billing
 * (such as `pre`) set `BILLFN_ENABLED=false` to keep billing persistence isolated.
 */
export function isAccountBillingEnabled(env: { BILLFN_ENABLED?: string }): boolean {
  return env.BILLFN_ENABLED?.trim().toLowerCase() !== "false";
}

/**
 * Creates BillFn with AuthFn ownership and distinct ingress and reconciliation credentials.
 * `@billfn/core` 0.7.1 refunds a charge for any resolved customer without a separate
 * authorization, so the customer refund route is refused before BillFn reaches a provider.
 * Plan changes are not available to customers yet, so their route is refused the same way.
 * Checkout is not open yet either: Dodo is mounted without it, for every price.
 */
export function createAccountBillFn(input: CreateAccountBillFnInput): BillFnInstance {
  const { auth, database, env, logger, regionId } = input;
  const subjects = new WeakMap<Request, BillableSubject>();
  const resolveSubject = async (request: Request) =>
    subjects.get(request) ?? await resolveBillingSubject(auth, request);
  const dodoApiKey = env.BILLFN_DODO_API_KEY?.trim();
  const dodoWebhookSecret = env.BILLFN_DODO_WEBHOOK_SECRET?.trim();
  const operationsToken = env.BILLFN_OPS_TOKEN?.trim();
  const authorizeOperations = operationsToken
    ? createStaticAdminKeyAuthorizer({ token: operationsToken })
    : undefined;
  const dodoEnvironment = env.BILLFN_DODO_ENVIRONMENT === "live_mode" ? "live_mode" : "test_mode";
  const catalog = createBillingCatalog(dodoEnvironment);
  const billing = createBillFn({
    db: wrapWithSchema(database, getSchema({ namespace: BILLING_NAMESPACE })),
    catalog,
    namespace: BILLING_NAMESPACE,
    basePath: ACCOUNT_BILLING_BASE_PATH,
    region: {
      id: env.BILLFN_REGION?.trim() || regionId,
      internalToken: env.BILLFN_INTERNAL_TOKEN?.trim() || undefined
    },
    providers: dodoApiKey && dodoWebhookSecret
      ? {
          dodo: withoutCheckout(createDodoProvider({
            apiKey: dodoApiKey,
            webhookSecret: dodoWebhookSecret,
            environment: dodoEnvironment
          }))
        }
      : undefined,
    auth: { resolveSubject },
    operations: {
      authorize: async (request) => {
        if (!authorizeOperations || !readBearerToken(request)) return false;
        const decision = await authorizeOperations(
          { request, action: "users.list" },
          { operationId: "billfn.ops.reconciliation" }
        );
        return typeof decision === "boolean" ? decision : decision.allowed;
      }
    },
    onEvent: (event) => {
      logger.info("nucleus account billing lifecycle event", { eventId: event.id, type: event.type });
    }
  });
  billing.router.use(async (request, _context, next) => {
    const { pathname } = new URL(request.url);
    const path = pathname.slice(ACCOUNT_BILLING_BASE_PATH.length);
    if (!path.startsWith("/webhooks/") && !path.startsWith("/ops/")) {
      try {
        subjects.set(request, await resolveSubject(request));
      } catch (error) {
        if (error instanceof AuthFnError) {
          return jsonError(request, error);
        }
        throw error;
      }
    }
    const routePath = billing.router.match(request.method, pathname)?.route.path;
    if (routePath === REFUND_ROUTE_PATH) {
      throw createBillFnError({
        code: "BILLFN_UNAUTHORIZED",
        message: "Refunds are not available to customers"
      });
    }
    if (routePath === CHANGE_ROUTE_PATH) {
      throw createBillFnError({
        code: "BILLFN_UNAUTHORIZED",
        message: "Plan changes are not available to customers"
      });
    }
    const response = await next();
    if (routePath === CHECKOUT_ROUTE_PATH && response.status === PROVIDER_UNSUPPORTED_STATUS) {
      throw checkoutUnavailable();
    }
    return routePath === STATUS_ROUTE_PATH && response.ok ? withoutRefusedCapabilities(response) : response;
  });
  const checkout = billing.router.match("POST", `${ACCOUNT_BILLING_BASE_PATH}${CHECKOUT_ROUTE_PATH}`)?.route;
  if (checkout) {
    const handleCheckout = checkout.handler;
    checkout.handler = async (request, context) => {
      const body = await readCheckoutBody(request);
      if (body instanceof Response) return body;
      refuseRetiredCheckoutPrice(body, catalog);
      const boundedRequest = new Request(request, { method: "POST", body });
      subjects.set(boundedRequest, await resolveSubject(request));
      return handleCheckout(boundedRequest, context);
    };
  }
  return billing;
}

/** Buffers the authenticated checkout body once before sale validation and dispatch. */
async function readCheckoutBody(request: Request): Promise<string | Response> {
  try {
    return await createRouteContext(request, {}, { maxBodyBytes: MAX_CHECKOUT_BODY_BYTES }).text();
  } catch (error) {
    if (!(error instanceof PayloadTooLargeError)) {
      throw createBillFnError({
        code: "BILLFN_VALIDATION_ERROR",
        message: "Request body must contain valid JSON"
      });
    }
    return Response.json({
      ok: false,
      error: {
        code: "BILLFN_PAYLOAD_TOO_LARGE",
        message: `The checkout body may hold at most ${MAX_CHECKOUT_BODY_BYTES} bytes`,
        status: 413,
        retryable: false
      }
    }, { status: 413 });
  }
}

/** Rejects new purchases of retired prices before BillFn creates a checkout. */
function refuseRetiredCheckoutPrice(json: string, catalog: BillFnCatalog) {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const { priceId, planKey, provider, interval } = body as Record<string, unknown>;
  if (typeof priceId !== "string") return;
  const plan = catalog.plans.find((entry) => entry.planKey === planKey);
  const price = plan?.prices.find((entry) =>
    entry.priceId === priceId && entry.provider === provider &&
    (interval === undefined || entry.interval === interval)
  );
  if (price && !isSoldToNewCustomers(catalog, price.priceId)) {
    throw checkoutUnavailable({ priceId: price.priceId, reason: "retired-price" });
  }
}

function checkoutUnavailable(details?: { priceId: string; reason: "retired-price" }) {
  return createBillFnError({
    code: "BILLFN_UNAUTHORIZED",
    message: "Checkout is not open to customers",
    details
  });
}

/**
 * The provider without checkout creation. BillFn looks for it after it has found the plan and price,
 * and before it stores a checkout session or reaches the provider. It then answers
 * `PROVIDER_UNSUPPORTED_STATUS`, which the checkout route turns into a 403.
 */
function withoutCheckout(provider: BillFnProviderAdapter): BillFnProviderAdapter {
  return { ...provider, createCheckout: undefined };
}

/** Drops the capabilities whose customer routes are refused from BillFn's status answer. */
async function withoutRefusedCapabilities(response: Response): Promise<Response> {
  const status = await response.json() as { data: { capabilities: string[] } };
  const capabilities = status.data.capabilities.filter((capability) => !REFUSED_CAPABILITIES.has(capability));
  return Response.json({ ...status, data: { ...status.data, capabilities } }, { status: response.status });
}

/** Resolves a full-scope AuthFn actor before BillFn reads customer billing data. */
async function resolveBillingSubject(
  auth: AccountFullAccessAuth,
  request: Request
): Promise<BillableSubject> {
  const resolved = await resolveAccountFullAccessActor(auth, request);
  if (!resolved.ok) {
    if (resolved.reason === "csrf") {
      throw createBillFnError({ code: "BILLFN_UNAUTHORIZED", message: "Invalid CSRF token" });
    }
    if (resolved.reason === "scope") {
      throw createBillFnError({ code: "BILLFN_UNAUTHORIZED", message: "Full app access is required" });
    }
    throw createBillFnError({ code: "BILLFN_UNAUTHENTICATED", message: "Authentication required" });
  }
  return { actorId: resolved.actorId };
}
