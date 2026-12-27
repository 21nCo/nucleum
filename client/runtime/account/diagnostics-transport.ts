import { createAuthFnClient } from "@authfn/client";
import account from "@nucleum/client/runtime/account/account.store";
import {
  createAccountSessionRequestPolicy,
  resolveAuthFnBaseUrl
} from "@nucleum/client/runtime/account/auth";
import { resolveAccountBaseUrl } from "@nucleum/client/runtime/account/network";
import { determineIfOffline } from "@nucleum/client/runtime/connectivity";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";

/** The longest note the account service accepts, in JavaScript string length. */
export const MAX_DIAGNOSTICS_NOTE_LENGTH = 2_000;

const SEND_TIMEOUT_MS = 30_000;

/** A diagnostic report as the user sends it. */
export type DiagnosticSubmission = {
  report: string;
  product: string;
  environment: string;
  appVersion: string;
  /** Sent exactly as typed, and left out when it is blank. */
  note?: string;
};

/** How sending a diagnostic report ended. */
export type DiagnosticSendResult =
  | "sent"
  | "offline"
  | "rate-limited"
  | "failed";

/**
 * Posts a diagnostic report once to the account service of the user's region.
 * It works with and without a session, and only the service links the report to
 * an account. Bearer sessions send only their token, without cookies; cookie
 * sessions keep the original CSRF token, which AuthFn checks against the
 * session at receipt. A report begun signed in says so, without naming the
 * account, and the service refuses it when the session has ended by then. The
 * draft owner stays local. Logs hold only the outcome.
 */
export async function sendDiagnosticReport(
  { note, ...submission }: DiagnosticSubmission,
  draftOwner: string | undefined
): Promise<DiagnosticSendResult> {
  try {
    if (await determineIfOffline()) return "offline";
    const region =
      (await clientStorage.get(ClientStorageKey.REGION)) ?? "insouth";
    const { credentials, getRequestHeaders } =
      await createAccountSessionRequestPolicy(region);
    const request = {
      method: "POST",
      headers: { "content-type": "application/json" }
    };
    const headers = await getRequestHeaders(request);
    if (await determineIfOffline()) return "offline";
    const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
    const session = await createAuthFnClient({
      baseUrl: resolveAuthFnBaseUrl(region),
      credentials,
      bearerToken: headers.get("authorization")?.slice("Bearer ".length),
      fetch: (input, init) =>
        fetch(input, { ...init, cache: "no-store", redirect: "error", signal })
    }).getSession();
    const currentHeaders = await getRequestHeaders(request);
    if (await determineIfOffline()) return "offline";
    if (!session.ok) return "failed";
    const currentOwner = session.data.session?.actorId.replace(/^user:/, "");
    const sessionHeader =
      credentials === "include" ? "x-authfn-csrf" : "authorization";
    if (
      currentOwner !== draftOwner ||
      account.get()?.userId !== draftOwner ||
      (draftOwner && !headers.get(sessionHeader)) ||
      headers.get(sessionHeader) !== currentHeaders.get(sessionHeader)
    ) {
      return "failed";
    }
    if (draftOwner) headers.set("x-nucleum-signed-in", "1");

    const response = await fetch(
      `${resolveAccountBaseUrl(region).replace(/\/$/, "")}/support/diagnostics`,
      {
        ...request,
        headers: draftOwner ? headers : request.headers,
        credentials: draftOwner ? credentials : "omit",
        redirect: "error",
        body: JSON.stringify(note?.trim() ? { ...submission, note } : submission),
        signal
      }
    );
    if (response.status === 201 && (await response.json())?.ok === true) {
      return "sent";
    }
    logger.error({ at: "sendDiagnosticReport", status: response.status });
    return response.status === 429 ? "rate-limited" : "failed";
  } catch {
    logger.error({ at: "sendDiagnosticReport" });
    return "failed";
  }
}
