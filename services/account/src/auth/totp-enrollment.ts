import type { TwoFactorEnrollmentUser } from "@authfn/two-factor";

/**
 * Decides whether a signed-in user may enroll an authenticator: everyone when
 * `AUTHFN_TOTP_ENROLLMENT_OPEN` is exactly `true`, otherwise only the account
 * IDs in the comma-separated `AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS`. Missing
 * or malformed settings admit nobody else. Sign-in never asks this.
 */
export function mayEnrollAuthenticator(user: TwoFactorEnrollmentUser): boolean {
  if (process.env.AUTHFN_TOTP_ENROLLMENT_OPEN === "true") return true;
  const testAccountIds = (process.env.AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return testAccountIds.includes(user.id);
}
