import { createAccountSessionRequestPolicy } from "@nucleum/client/runtime/account/auth";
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
 * sessions add their CSRF token. Logs hold the outcome, never the report or note.
 */
export async function sendDiagnosticReport({
  note,
  ...submission
}: DiagnosticSubmission): Promise<DiagnosticSendResult> {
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
    const response = await fetch(
      `${resolveAccountBaseUrl(region).replace(/\/$/, "")}/support/diagnostics`,
      {
        ...request,
        headers,
        credentials,
        redirect: "error",
        body: JSON.stringify(note?.trim() ? { ...submission, note } : submission),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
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
