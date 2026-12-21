import { createHash, timingSafeEqual } from "node:crypto";
import {
  createBillFn,
  createBillFnError,
  getSchema,
  type BillableSubject,
  type BillFnInstance
} from "@billfn/core";
import { createDodoProvider } from "@billfn/provider-dodo";
import type { Logger } from "@logfn/core";
import { wrapWithSchema, type Adapter } from "@superfunctions/db";
import { AuthFnCsrfInvalidError, AuthFnError, type AuthFnServer } from "authfn";
import { hasFullAppAccess, resolveAppScopeAccess } from "../datafn/app-scopes.js";

/** HTTP mount point for the regional BillFn instance. */
export const ACCOUNT_BILLING_BASE_PATH = "/billfn";

const BILLING_NAMESPACE = "billfn";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Billing dependencies for one regional account service. */
export interface CreateAccountBillFnInput {
  auth: Pick<AuthFnServer, "provider" | "authorizeMutation">;
  database: Adapter;
  regionId: string;
  env: Record<string, string | undefined>;
  logger: Logger;
}

/** Creates BillFn with AuthFn ownership and distinct ingress and reconciliation credentials. */
export function createAccountBillFn(input: CreateAccountBillFnInput): BillFnInstance {
  const { auth, database, env, logger, regionId } = input;
  const subjects = new WeakMap<Request, BillableSubject>();
  const resolveSubject = async (request: Request) =>
    subjects.get(request) ?? await resolveBillingSubject(auth, request);
  const dodoApiKey = env.BILLFN_DODO_API_KEY?.trim();
  const dodoWebhookSecret = env.BILLFN_DODO_WEBHOOK_SECRET?.trim();
  const operationsToken = env.BILLFN_OPS_TOKEN?.trim();
  const operationsDigest = operationsToken ? tokenDigest(operationsToken) : undefined;
  const billing = createBillFn({
    db: wrapWithSchema(database, getSchema({ namespace: BILLING_NAMESPACE })),
    catalog: { plans: [] },
    namespace: BILLING_NAMESPACE,
    basePath: ACCOUNT_BILLING_BASE_PATH,
    region: {
      id: env.BILLFN_REGION?.trim() || regionId,
      internalToken: env.BILLFN_INTERNAL_TOKEN?.trim() || undefined
    },
    providers: dodoApiKey && dodoWebhookSecret
      ? {
          dodo: createDodoProvider({
            apiKey: dodoApiKey,
            webhookSecret: dodoWebhookSecret,
            environment: env.BILLFN_DODO_ENVIRONMENT === "live_mode" ? "live_mode" : "test_mode"
          })
        }
      : undefined,
    auth: { resolveSubject },
    operations: {
      authorize: (request) => {
        const presented = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
        return !!operationsDigest && !!presented && timingSafeEqual(tokenDigest(presented), operationsDigest);
      }
    },
    onEvent: (event) => {
      logger.info("nucleus account billing lifecycle event", { eventId: event.id, type: event.type });
    }
  });
  billing.router.use(async (request, _context, next) => {
    const path = new URL(request.url).pathname.slice(ACCOUNT_BILLING_BASE_PATH.length);
    if (!path.startsWith("/webhooks/") && !path.startsWith("/ops/")) {
      subjects.set(request, await resolveSubject(request));
    }
    return next();
  });
  return billing;
}

/** Resolves a full-scope AuthFn actor before BillFn reads customer billing data. */
async function resolveBillingSubject(
  auth: CreateAccountBillFnInput["auth"],
  request: Request
): Promise<BillableSubject> {
  const session = await (SAFE_METHODS.has(request.method)
    ? auth.provider.authenticate(request)
    : auth.authorizeMutation(request)
  ).catch((error: unknown) => {
    if (error instanceof AuthFnCsrfInvalidError) {
      throw createBillFnError({ code: "BILLFN_UNAUTHORIZED", message: "Invalid CSRF token" });
    }
    if (error instanceof AuthFnError && error.status === 401) return null;
    throw error;
  });
  if (!session?.actorId) {
    throw createBillFnError({ code: "BILLFN_UNAUTHENTICATED", message: "Authentication required" });
  }
  if (!hasFullAppAccess(resolveAppScopeAccess(session))) {
    throw createBillFnError({ code: "BILLFN_UNAUTHORIZED", message: "Full app access is required" });
  }
  return { actorId: session.actorId };
}

/** SHA-256 gives every token comparison the same input length. */
function tokenDigest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}
