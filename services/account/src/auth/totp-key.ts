import { Buffer } from "node:buffer";
import { AuthFnConfigError } from "authfn";

/** Stable AuthFn reference stored with encrypted TOTP enrollments. */
export const ACCOUNT_TOTP_KEY_REF = "authfn-2fa";

/** Reads the runtime secret only when AuthFn needs to encrypt or decrypt an enrollment. */
export function createAccountTotpKeyResolver(
  readSecret: () => string | undefined | Promise<string | undefined>
) {
  return async (keyRef: string): Promise<Buffer> => {
    if (keyRef !== ACCOUNT_TOTP_KEY_REF) {
      throw new AuthFnConfigError("Unknown TOTP encryption key reference");
    }

    let encodedKey: string | undefined;
    try {
      encodedKey = await readSecret();
    } catch {
      throw new AuthFnConfigError("Could not read AUTHFN_TOTP_ENCRYPTION_KEY");
    }

    if (typeof encodedKey === "string" && /^[A-Za-z0-9+/]{43}=$/.test(encodedKey)) {
      const key = Buffer.from(encodedKey, "base64");
      if (key.length === 32 && key.toString("base64") === encodedKey) return key;
    }
    throw new AuthFnConfigError("AUTHFN_TOTP_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  };
}
