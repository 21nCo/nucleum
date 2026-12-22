import {
  AuthFnApiKeyRevokedError,
  AuthFnCsrfInvalidError,
  AuthFnInvalidCredentialsError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnUnauthenticatedError,
  type AuthFnServer
} from "authfn";
import { hasFullAppAccess, resolveAppScopeAccess } from "../datafn/app-scopes.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** AuthFn errors that mean the request carries no usable session. */
const SESSION_ABSENT_ERRORS = [
  AuthFnUnauthenticatedError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnInvalidCredentialsError,
  AuthFnApiKeyRevokedError
] as const;

/** AuthFn operations needed to resolve a full-access account actor. */
export type AccountFullAccessAuth = Pick<AuthFnServer, "provider" | "authorizeMutation">;

/** Outcome of authenticating a full-access account session for an integration route. */
export type AccountFullAccessActorResult =
  | { ok: true; actorId: string }
  | { ok: false; reason: "unauthenticated" | "csrf" | "scope" };

/**
 * Resolves the AuthFn actor for integrations that grant the actor full access
 * to its owned resources (such as FileFn and BillFn). Safe methods use
 * `provider.authenticate`, unsafe methods use `authorizeMutation` so cookie
 * sessions must present a valid CSRF token, and only full-app-scope sessions
 * are accepted. Missing, expired, revoked or invalid credentials resolve to
 * `unauthenticated`, CSRF failures to `csrf`, and restricted API keys to
 * `scope`; all other AuthFn errors (such as region mismatches or unavailable
 * placement directories) propagate to the caller unchanged.
 */
export async function resolveAccountFullAccessActor(
  auth: AccountFullAccessAuth,
  request: Request
): Promise<AccountFullAccessActorResult> {
  try {
    const session = SAFE_METHODS.has(request.method.toUpperCase())
      ? await auth.provider.authenticate(request)
      : await auth.authorizeMutation(request);
    if (!session?.actorId) {
      return { ok: false, reason: "unauthenticated" };
    }
    if (!hasFullAppAccess(resolveAppScopeAccess(session))) {
      return { ok: false, reason: "scope" };
    }
    return { ok: true, actorId: session.actorId };
  } catch (error) {
    if (error instanceof AuthFnCsrfInvalidError) {
      return { ok: false, reason: "csrf" };
    }
    if (SESSION_ABSENT_ERRORS.some((type) => error instanceof type)) {
      return { ok: false, reason: "unauthenticated" };
    }
    throw error;
  }
}
