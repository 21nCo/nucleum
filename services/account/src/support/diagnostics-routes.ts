import { createRouteContext, PayloadTooLargeError } from "@superfunctions/http";
import { createRateLimiter } from "@superfunctions/middleware";
import type { RuntimeStores } from "@superfunctions/db";
import type { Logger } from "@logfn/core";
import { AuthFnError } from "authfn";
import { jsonError, resolveRequestId } from "authfn/http/envelopes";
import type { Hono } from "hono";
import {
  resolveAccountFullAccessActor,
  type AccountFullAccessAuth
} from "../auth/full-access-session.js";

/** Path that accepts diagnostic reports. */
export const DIAGNOSTICS_PATH = "/support/diagnostics";

/** The largest request body accepted, note included. */
export const MAX_DIAGNOSTICS_BYTES = 32_768;

/** The longest note accepted, in JavaScript string length. */
export const MAX_DIAGNOSTICS_NOTE_LENGTH = 2_000;

/** Reports accepted per hour for one account, or one client IP without a session. */
export const MAX_DIAGNOSTICS_PER_HOUR = 5;

const HOUR_MS = 3_600_000;
const MAX_LABEL_LENGTH = 128;
const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  "report",
  "product",
  "environment",
  "appVersion",
  "note"
]);

/** The fields a client sends. `note` is null when it is missing or blank. */
export interface DiagnosticSubmission {
  report: string;
  product: string;
  environment: string;
  appVersion: string;
  note: string | null;
}

/** A checked report with the fields only the server sets. */
export interface DiagnosticReport extends DiagnosticSubmission {
  /** The session's account, or null for a request without a session. */
  accountId: string | null;
  receivedAt: Date;
  regionId: string;
}

/** Keeps accepted diagnostic reports. */
export interface DiagnosticReportStore {
  save(report: DiagnosticReport): Promise<void>;
}

/** Inputs for mounting the diagnostic report endpoint on the account app. */
export interface RegisterDiagnosticsRoutesInput {
  app: Hono;
  auth: AccountFullAccessAuth;
  /** Undefined answers every report with 503. */
  store: DiagnosticReportStore | undefined;
  stores: RuntimeStores;
  regionId: string;
  logger: Logger;
  resolveClientIp?: (request: Request) => string | undefined | Promise<string | undefined>;
}

const REJECTIONS = {
  unavailable: [503, "DIAGNOSTICS_UNAVAILABLE", "Diagnostic reports are not configured for this region"],
  too_large: [413, "DIAGNOSTICS_TOO_LARGE", `A diagnostic report may hold at most ${MAX_DIAGNOSTICS_BYTES} bytes`],
  invalid: [400, "DIAGNOSTICS_INVALID", "The diagnostic report is not valid"],
  forbidden: [403, "DIAGNOSTICS_FORBIDDEN", "This session may not send a diagnostic report"],
  rate_limited: [429, "DIAGNOSTICS_RATE_LIMITED", "Too many diagnostic reports"],
  store_failed: [500, "DIAGNOSTICS_STORE_FAILED", "The diagnostic report could not be saved"]
} as const;

type Rejection = keyof typeof REJECTIONS;

/**
 * Registers `POST /support/diagnostics`, which checks a report and its limits
 * and passes it to the store. The account link comes only from the session.
 * The report and note reach nothing but the store: logs hold the outcome, body
 * size and request ID, and a store error is dropped because database errors
 * can quote the values they failed on.
 */
export function registerDiagnosticsRoutes(input: RegisterDiagnosticsRoutesInput): void {
  const { app, auth, store, stores, regionId, logger } = input;
  const limiter = createRateLimiter({
    windowMs: HOUR_MS,
    maxRequests: MAX_DIAGNOSTICS_PER_HOUR,
    keyPrefix: "support-diagnostics:",
    algorithm: "sliding-window",
    atomicStore: stores.atomicKv,
    persistence: stores.kv
  });

  app.post(DIAGNOSTICS_PATH, async (c) => {
    const request = c.req.raw;
    const requestId = resolveRequestId(request);
    let bytes: number | undefined;
    const reject = (outcome: Rejection, headers?: Record<string, string>): Response => {
      const [status, code, message] = REJECTIONS[outcome];
      logger[status >= 500 ? "error" : "info"]("diagnostic report", { outcome, bytes, requestId });
      return Response.json(
        { ok: false, error: { code, message }, requestId },
        { status, headers: { ...headers, "x-request-id": requestId } }
      );
    };

    if (!store) return reject("unavailable");

    let body: string;
    try {
      body = await createRouteContext(request, {}, { maxBodyBytes: MAX_DIAGNOSTICS_BYTES }).text();
    } catch (error) {
      if (error instanceof PayloadTooLargeError) return reject("too_large");
      throw error;
    }
    bytes = new TextEncoder().encode(body).byteLength;
    const submission = parseSubmission(body);
    if (!submission) return reject("invalid");

    let accountId: string | null;
    try {
      const actor = await resolveAccountFullAccessActor(auth, request);
      if (!actor.ok && actor.reason !== "unauthenticated") return reject("forbidden");
      accountId = actor.ok ? actor.actorId : null;
    } catch (error) {
      if (error instanceof AuthFnError) return jsonError(request, error);
      throw error;
    }

    const clientIp = accountId ? undefined : (await input.resolveClientIp?.(request))?.trim();
    const limit = await limiter.check({
      key: accountId ? `account:${accountId}` : clientIp ? `ip:${clientIp}` : "anonymous"
    });
    if (!limit.allowed) {
      const seconds = Math.ceil((Date.parse(limit.resetAt) - Date.now()) / 1_000);
      return reject("rate_limited", { "retry-after": String(Math.max(1, seconds)) });
    }

    try {
      await store.save({ ...submission, accountId, receivedAt: new Date(), regionId });
    } catch {
      return reject("store_failed");
    }
    logger.info("diagnostic report", { outcome: "saved", bytes, requestId });
    return Response.json(
      { ok: true, requestId },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  });
}

/** Returns the checked fields, or null for malformed JSON, an unknown field or a wrong value. */
function parseSubmission(body: string): DiagnosticSubmission | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((name) => !KNOWN_FIELDS.has(name))) return null;

  const { report, product, environment, appVersion, note = "" } = fields;
  if (!isFilled(report)) return null;
  if (!isLabel(product) || !isLabel(environment) || !isLabel(appVersion)) return null;
  if (typeof note !== "string" || note.length > MAX_DIAGNOSTICS_NOTE_LENGTH) return null;
  return { report, product, environment, appVersion, note: note.trim() ? note : null };
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isLabel(value: unknown): value is string {
  return isFilled(value) && value.length <= MAX_LABEL_LENGTH;
}
