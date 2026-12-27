import type { TwoFactorEnrollmentUser } from "@authfn/two-factor";
import { readCsv } from "./csv.js";

const ENROLLMENT_SETTINGS = [
  "AUTHFN_TOTP_ENROLLMENT_OPEN",
  "AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS"
] as const;

/**
 * Decides whether a signed-in user may enroll an authenticator: everyone when
 * `AUTHFN_TOTP_ENROLLMENT_OPEN` is exactly `true`, otherwise only the account
 * IDs in the comma-separated `AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS`. Missing
 * or malformed settings admit nobody else. Sign-in never asks this.
 */
export function mayEnrollAuthenticator(user: TwoFactorEnrollmentUser): boolean {
  if (process.env.AUTHFN_TOTP_ENROLLMENT_OPEN === "true") return true;
  return readCsv(process.env.AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS).includes(user.id);
}

/**
 * Makes the enrollment settings in the Worker's process environment match its
 * current bindings. A missing or non-text binding clears the setting, so an
 * earlier value never keeps enrollment open. It runs without waiting, so no
 * other request sees half-applied settings.
 */
export function applyWorkerEnrollmentSettings(
  bindings: Record<string, unknown>,
  target: Record<string, string | undefined>
): void {
  for (const name of ENROLLMENT_SETTINGS) {
    const value = bindings[name];
    if (typeof value === "string") target[name] = value;
    else delete target[name];
  }
}
