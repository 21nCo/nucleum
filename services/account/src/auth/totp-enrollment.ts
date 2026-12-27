import { AsyncLocalStorage } from "node:async_hooks";
import type { TwoFactorEnrollmentUser } from "@authfn/two-factor";
import { readCsv } from "./csv.js";

/** The bindings of the Worker request being handled; unset in the Node service. */
const workerBindings = new AsyncLocalStorage<Record<string, unknown>>();

/**
 * Decides whether a signed-in user may enroll an authenticator: everyone when
 * `AUTHFN_TOTP_ENROLLMENT_OPEN` is exactly `true`, otherwise only the account
 * IDs in the comma-separated `AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS`. Missing
 * or malformed settings admit nobody else. A Worker request reads its own
 * bindings, the Node service its process environment. Sign-in never asks this.
 */
export function mayEnrollAuthenticator(user: TwoFactorEnrollmentUser): boolean {
  const settings = workerBindings.getStore() ?? process.env;
  if (settings.AUTHFN_TOTP_ENROLLMENT_OPEN === "true") return true;
  const testAccountIds = settings.AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS;
  return typeof testAccountIds === "string" && readCsv(testAccountIds).includes(user.id);
}

/**
 * Handles a Worker request with the enrollment settings of its own bindings.
 * Requests that overlap in one isolate share `process.env`, so a setting kept
 * there could decide another request's enrollment.
 */
export function withWorkerEnrollmentSettings<T>(
  bindings: Record<string, unknown>,
  handle: () => T
): T {
  return workerBindings.run(bindings, handle);
}
