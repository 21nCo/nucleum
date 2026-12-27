import { createRouteContext, parseCookies, PayloadTooLargeError } from "@superfunctions/http";
import { createRateLimiter } from "@superfunctions/middleware";
import type { AtomicKVStoreAdapter, RuntimeStores } from "@superfunctions/db";
import type { Logger } from "@logfn/core";
import {
  AuthFnApiKeyRevokedError,
  AuthFnCsrfInvalidError,
  AuthFnError,
  AuthFnInvalidCredentialsError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnUnauthenticatedError,
  type AuthFnServer,
  type AuthFnSession
} from "authfn";
import { createRequestId, errorEnvelope } from "authfn/http/envelopes";
import type { Hono } from "hono";
import { hasFullAppAccess, resolveAppScopeAccess } from "../datafn/app-scopes.js";

/** Path that accepts diagnostic reports. */
export const DIAGNOSTICS_PATH = "/support/diagnostics";

/**
 * Marks a report begun signed in, whatever its value. It names no account and
 * only makes the check stricter: without a full session the report is refused.
 */
const DIAGNOSTICS_SIGNED_IN_HEADER = "x-nucleum-signed-in";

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
  /**
   * Keeps the report, unless it is linked to an account that `accountExists`
   * no longer finds; that report is not kept and the save rejects.
   */
  save(report: DiagnosticReport, accountExists: AccountExists): Promise<void>;
}

/** Resolves true while AuthFn still holds the account. */
export type AccountExists = (accountId: string) => Promise<boolean>;

const SESSION_ABSENT_ERRORS = [
  AuthFnUnauthenticatedError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnInvalidCredentialsError,
  AuthFnApiKeyRevokedError
] as const;

type DiagnosticsAuth = Pick<
  AuthFnServer,
  "authorizeMutation" | "cookieNamesForRequest"
>;

/** Inputs for mounting the diagnostic report endpoint on the account app. */
export interface RegisterDiagnosticsRoutesInput {
  app: Hono;
  auth: DiagnosticsAuth;
  /** Undefined answers every report with 503. */
  store: DiagnosticReportStore | undefined;
  accountExists: AccountExists;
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
 * and passes it to the store. The account link comes only from the session, and
 * a report marked as begun signed in is refused without one.
 * The report and note reach nothing but the store: logs hold the outcome, body
 * size and request ID, and error text is dropped because it can quote the
 * values it failed on. The server makes the request ID and ignores an inbound
 * `x-request-id`, which could hold a credential. Register it before the request
 * observation middleware, which would also log the method, path, region and
 * timing.
 */
export function registerDiagnosticsRoutes(input: RegisterDiagnosticsRoutesInput): void {
  const { app, auth, store, accountExists, stores, regionId, logger } = input;
  const limiter =
    typeof stores.atomicKv?.compareAndSet === "function"
      ? createRateLimiter({
          windowMs: HOUR_MS,
          maxRequests: MAX_DIAGNOSTICS_PER_HOUR,
          keyPrefix: "support-diagnostics:",
          algorithm: "sliding-window",
          atomicStore: keepForFullWindow(stores.atomicKv)
        })
      : undefined;

  app.post(DIAGNOSTICS_PATH, async (c) => {
    const request = c.req.raw;
    const requestId = createRequestId();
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
      const read = await readBody(request);
      bytes = read.bytes;
      const submission = parseSubmission(read.body);
      if (!submission) return reject("invalid");

      const link = await resolveAccountLink(auth, request);
      if (!link) return reject("forbidden");
      const { accountId } = link;
      if (!accountId && request.headers.has(DIAGNOSTICS_SIGNED_IN_HEADER)) return reject("forbidden");

      const clientIp = accountId ? undefined : (await input.resolveClientIp?.(request))?.trim();
      const limit = await limiter.check({
        key: accountId ? `account:${accountId}` : clientIp ? `ip:${clientIp}` : "anonymous"
      });
      if (!limit.allowed) {
        const seconds = Math.ceil((Date.parse(limit.resetAt) - Date.now()) / 1_000);
        return reject("rate_limited", { "retry-after": String(Math.max(1, seconds)) });
      }

      try {
        await store.save({ ...submission, accountId, receivedAt: new Date(), regionId }, accountExists);
      } catch {
        return reject("store_failed");
      }
    } catch (error) {
      if (error instanceof PayloadTooLargeError) return reject("too_large");
      if (error instanceof MalformedTextError) {
        bytes = error.bytes;
        return reject("invalid");
      }
      if (error instanceof AuthFnError) {
        logger.error("diagnostic report", { outcome: "auth_failed", bytes, requestId });
        return Response.json(errorEnvelope(requestId, error), {
          status: error.status,
          headers: { "x-request-id": requestId }
        });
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

class MalformedTextError extends Error {
  constructor(readonly bytes: number) {
    super();
  }
}

/**
 * Reads the body up to the size limit, then checks UTF-8 strictly. Decoding
 * after the shared bounded reader ensures an oversized body with malformed
 * bytes still answers 413 rather than 400.
 */
async function readBody(request: Request): Promise<{ body: string; bytes: number }> {
  if (!request.body) {
    const body = await createRouteContext(
      request,
      {},
      { maxBodyBytes: MAX_DIAGNOSTICS_BYTES }
    ).text();
    return { body, bytes: new TextEncoder().encode(body).byteLength };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stream = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total <= MAX_DIAGNOSTICS_BYTES) {
          chunks.push(new Uint8Array(chunk));
        }
        controller.enqueue(chunk);
      }
    })
  );
  const { url, method, headers } = request;
  const checked = new Request(url, { method, headers, body: stream, duplex: "half" } as RequestInit);
  try {
    await createRouteContext(checked, {}, { maxBodyBytes: MAX_DIAGNOSTICS_BYTES }).text();
  } catch (error) {
    if (!stream.locked) {
      void stream.cancel().catch(() => undefined);
    }
    throw error;
  }
  const raw = concatBytes(chunks, total);
  try {
    return { body: new TextDecoder("utf-8", { fatal: true }).decode(raw), bytes: total };
  } catch {
    throw new MalformedTextError(total);
  }
}

function concatBytes(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Returns the account of a signed-in session, or a null account for a request
 * without one; an API key is no session. Returns null when the request carries
 * a session cookie that AuthFn does not accept for a change, whether it is
 * empty, malformed, forged, expired, revoked or unknown.
 */
async function resolveAccountLink(
  auth: DiagnosticsAuth,
  request: Request
): Promise<{ accountId: string | null } | null> {
  const { sessionCookieName } = await auth.cookieNamesForRequest(request);
  const cookies = parseCookies(request);
  const hasSessionCookie = hasCookieNamed(request, sessionCookieName) || sessionCookieName in cookies;
  if (hasSessionCookie && !cookies[sessionCookieName]) return null;

  let session: AuthFnSession;
  try {
    session = await auth.authorizeMutation(request);
  } catch (error) {
    if (error instanceof AuthFnCsrfInvalidError) return null;
    if (SESSION_ABSENT_ERRORS.some((type) => error instanceof type)) {
      return hasSessionCookie ? null : { accountId: null };
    }
    throw error;
  }

  if (
    session.type === "session" &&
    session.actorId &&
    hasFullAppAccess(resolveAppScopeAccess(session))
  ) {
    return { accountId: session.actorId };
  }
  return hasSessionCookie ? null : { accountId: null };
}

function hasCookieNamed(request: Request, name: string): boolean {
  const header = request.headers.get("cookie");
  if (!header) return false;
  return header.split(";").some((part) => part.split("=")[0]?.trim() === name);
}

/**
 * Returns the checked fields, or null for malformed JSON, an unknown field or a
 * wrong value. Text that PostgreSQL cannot keep exactly is one: a NUL character
 * is refused there, and half of a surrogate pair is stored as another character.
 */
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
  if (Object.values(fields).some((field) => typeof field === "string" && !isStorable(field))) return null;

  const { report, product, environment, appVersion, note = "" } = fields;
  if (!isFilled(report)) return null;
  if (!isLabel(product) || !isLabel(environment) || !isLabel(appVersion)) return null;
  if (typeof note !== "string" || note.length > MAX_DIAGNOSTICS_NOTE_LENGTH) return null;
  return { report, product, environment, appVersion, note: note.trim() ? note : null };
}

function isStorable(text: string): boolean {
  return !text.includes("\0") && !/\p{Surrogate}/u.test(text);
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isLabel(value: unknown): value is string {
  return isFilled(value) && value.length <= MAX_LABEL_LENGTH;
}
