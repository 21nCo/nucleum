import { createRouteContext, parseCookies, PayloadTooLargeError } from "@superfunctions/http";
import { createRateLimiter } from "@superfunctions/middleware";
import type { AtomicKVStoreAdapter, RuntimeStores } from "@superfunctions/db";
import type { Logger } from "@logfn/core";
import { AuthFnError, type AuthFnServer } from "authfn";
import { jsonError, resolveRequestId } from "authfn/http/envelopes";
import type { Hono } from "hono";
import { resolveAccountFullAccessActor } from "../auth/full-access-session.js";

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

type DiagnosticsAuth = Pick<
  AuthFnServer,
  "provider" | "authorizeMutation" | "cookieNamesForRequest"
>;

/** Inputs for mounting the diagnostic report endpoint on the account app. */
export interface RegisterDiagnosticsRoutesInput {
  app: Hono;
  auth: DiagnosticsAuth;
  /** Undefined answers every report with 503. */
  store: DiagnosticReportStore | undefined;
  /** Without `atomicKv` the hourly limit cannot hold, so every report gets 503. */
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
  store_failed: [500, "DIAGNOSTICS_STORE_FAILED", "The diagnostic report could not be saved"],
  failed: [500, "DIAGNOSTICS_FAILED", "The diagnostic report could not be handled"]
} as const;

type Rejection = keyof typeof REJECTIONS;

/**
 * Registers `POST /support/diagnostics`, which checks a report and its limits
 * and passes it to the store. The account link comes only from the session.
 * The report and note reach nothing but the store: logs hold the outcome, body
 * size and request ID, and error text is dropped because it can quote the
 * values it failed on. Register it before the request observation middleware,
 * which would also log the method, path, region and timing.
 */
export function registerDiagnosticsRoutes(input: RegisterDiagnosticsRoutesInput): void {
  const { app, auth, store, stores, regionId, logger } = input;
  const limiter = stores.atomicKv && createRateLimiter({
    windowMs: HOUR_MS,
    maxRequests: MAX_DIAGNOSTICS_PER_HOUR,
    keyPrefix: "support-diagnostics:",
    algorithm: "sliding-window",
    atomicStore: keepForFullWindow(stores.atomicKv)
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

    if (!store || !limiter) return reject("unavailable");

    try {
      const body = await readBody(request);
      bytes = new TextEncoder().encode(body).byteLength;
      const submission = parseSubmission(body);
      if (!submission) return reject("invalid");

      const link = await resolveAccountLink(auth, request);
      if (!link) return reject("forbidden");
      const { accountId } = link;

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
    } catch (error) {
      if (error instanceof PayloadTooLargeError) return reject("too_large");
      if (error instanceof MalformedTextError) return reject("invalid");
      if (error instanceof AuthFnError) {
        logger.error("diagnostic report", { outcome: "auth_failed", bytes, requestId });
        return jsonError(request, error);
      }
      return reject("failed");
    }
    logger.info("diagnostic report", { outcome: "saved", bytes, requestId });
    return Response.json(
      { ok: true, requestId },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  });
}

/**
 * Keeps each counter for a full window after its last write. The sliding window
 * drops old entries itself, but gives the whole counter the lifetime of its
 * oldest entry, so the newer ones would be forgotten with it.
 */
function keepForFullWindow(store: AtomicKVStoreAdapter): AtomicKVStoreAdapter {
  return {
    get: (key) => store.get(key),
    set: (entry) => store.set(entry),
    delete: (key) => store.delete(key),
    setIfAbsent: (entry) => store.setIfAbsent(entry),
    incr: (entry) => store.incr(entry),
    compareAndSet:
      store.compareAndSet &&
      ((entry) => store.compareAndSet!({ ...entry, ttlSeconds: HOUR_MS / 1_000 }))
  };
}

class MalformedTextError extends Error {}

/**
 * Reads the body up to the size limit. The shared reader replaces malformed
 * UTF-8 silently, so the bytes pass a strict decoder on their way to it.
 */
async function readBody(request: Request): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = (chunk?: Uint8Array): void => {
    try {
      decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw new MalformedTextError();
    }
  };
  const body = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        decode(chunk);
        controller.enqueue(chunk);
      },
      flush: () => decode()
    })
  );
  const { url, method, headers } = request;
  const checked = new Request(url, { method, headers, body, duplex: "half" } as RequestInit);
  return createRouteContext(checked, {}, { maxBodyBytes: MAX_DIAGNOSTICS_BYTES }).text();
}

/**
 * Returns the account of a signed-in session, or a null account for a request
 * without one; an API key is no session. Returns null when the request carries
 * a session cookie that AuthFn does not accept for a change, whether it is
 * forged, expired, revoked or unknown.
 */
async function resolveAccountLink(
  auth: DiagnosticsAuth,
  request: Request
): Promise<{ accountId: string | null } | null> {
  const actor = await resolveAccountFullAccessActor(auth, request);
  if (actor.ok) {
    const session = await auth.provider.authenticate(request);
    if (session?.type === "session") return { accountId: session.actorId };
  }
  const { sessionCookieName } = await auth.cookieNamesForRequest(request);
  return sessionCookieName in parseCookies(request) ? null : { accountId: null };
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
