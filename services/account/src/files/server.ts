import { AsyncLocalStorage } from "node:async_hooks";
import {
  createDefaultAuthorizer,
  createFileFn,
  createNucleusPolicies,
  forbidden,
  getSchema,
  type FileFn,
  type FileFnPrincipal,
  type FileFnRuntime,
  type Policy
} from "@filefn/server";
import {
  wrapWithSchema,
  type Adapter,
  type RuntimeStores
} from "@superfunctions/db";
import type { StorageAdapter } from "@superfunctions/storage";
import {
  AuthFnApiKeyRevokedError,
  AuthFnCsrfInvalidError,
  AuthFnInvalidCredentialsError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnUnauthenticatedError,
  type AuthFnServer
} from "authfn";
import type { AccountFileProcessing } from "./processing.js";
import { hasFullAppAccess, resolveAppScopeAccess } from "../datafn/app-scopes.js";

/** Path prefix the account service mounts FileFn under. */
export const ACCOUNT_FILES_BASE_PATH = "/files";

const FILEFN_NAMESPACE = "filefn";

const SVG_MEDIA_TYPE = "image/svg+xml";

const UPLOAD_INIT_PATH = `${ACCOUNT_FILES_BASE_PATH}/upload/init`;

/** FileFn's own cap on a JSON request body (`MAX_JSON_BODY_BYTES`). */
const MAX_UPLOAD_INIT_BODY_BYTES = 64 * 1024;

/** Holds the current upload init's SVG declaration once FileFn reads its body. */
const svgUploadAdmission = new AsyncLocalStorage<{ declared?: string }>();

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** AuthFn errors that mean the request carries no usable session. */
const SESSION_ABSENT_ERRORS = [
  AuthFnUnauthenticatedError,
  AuthFnSessionExpiredError,
  AuthFnSessionRevokedError,
  AuthFnInvalidCredentialsError,
  AuthFnApiKeyRevokedError
] as const;

/** AuthFn operations FileFn needs to resolve the request principal. */
export type AccountFileAuth = Pick<AuthFnServer, "provider" | "authorizeMutation">;

/** Dependencies for the account-service FileFn instance. */
export interface CreateAccountFileFnInput {
  /** AuthFn server whose sessions identify the FileFn principal. */
  auth: AccountFileAuth;
  /** Regional Postgres adapter holding the FileFn tables. */
  database: Adapter;
  /** The region's R2 storage adapter. */
  storage: StorageAdapter;
  /** Shared runtime stores passed through to FileFn. */
  stores?: RuntimeStores;
  /** Host hooks, such as the Worker `defer` that extends the request. */
  runtime?: FileFnRuntime;
  /** Server processing of uploads; omitted, uploads are not processed. */
  processing?: AccountFileProcessing;
}

/**
 * Creates the account-service FileFn instance: AuthFn sessions resolve the
 * principal, the owner or an unexpired grant authorizes each read, write and
 * delete, Nucleus policies cap uploads at 100 MB and the allowed types, and
 * the router serves under `/files`. The account mount serves SVG file bytes
 * as sandboxed attachments, so its policies explicitly allow SVG uploads.
 * Serve its requests through {@link handleAccountFileRequest}.
 */
export function createAccountFileFn(input: CreateAccountFileFnInput): FileFn {
  return createFileFn({
    database: input.database,
    storage: input.storage,
    stores: input.stores,
    namespace: FILEFN_NAMESPACE,
    authorizer: createDefaultAuthorizer({
      db: wrapWithSchema(input.database, getSchema({ namespace: FILEFN_NAMESPACE })),
      namespace: FILEFN_NAMESPACE,
      adminRoles: []
    }),
    policies: createNucleusPolicies().map(admitSvgUploads),
    auth: {
      required: true,
      resolveSession: createAccountFileSessionResolver(input.auth)
    },
    basePath: ACCOUNT_FILES_BASE_PATH,
    runtime: input.runtime,
    processing: input.processing
  });
}

/**
 * Handles one `/files` request with the account FileFn. FileFn matches an
 * allowed type other than a wildcard against the whole declared media type,
 * so an upload init declaring SVG with parameters (`image/svg+xml;
 * charset=utf-8`) is admitted on its essence here, as FileFn 0.6 admitted it
 * through `image/*`. Observe the body only as FileFn reads it after its
 * session, replay scope and rate-limit checks. The original bytes reach
 * FileFn unchanged, so it stores and fingerprints the declared type as sent.
 */
export function handleAccountFileRequest(fileFn: FileFn, request: Request): Promise<Response | null> {
  if (!request.body || request.method !== "POST" || new URL(request.url).pathname !== UPLOAD_INIT_PATH) {
    return fileFn.router.handle(request);
  }
  const admission: { declared?: string } = {};
  const body = observeUploadInitBody(request.body, (text) => {
    admission.declared = readDeclaredSvgMediaType(text);
  });
  const init = { body, duplex: "half" } as const;
  return svgUploadAdmission.run(admission, () => fileFn.router.handle(new Request(request, init)));
}

/** A policy whose allowed types also name SVG, and the SVG type with parameters an upload init declares. */
function admitSvgUploads(policy: Policy): Policy {
  const contentTypes = policy.contentTypes?.concat(SVG_MEDIA_TYPE);
  return {
    ...policy,
    get contentTypes() {
      const declared = svgUploadAdmission.getStore()?.declared;
      return declared && contentTypes ? contentTypes.concat(declared) : contentTypes;
    }
  };
}

/**
 * Returns the exact declaration when an upload init names SVG with parameters.
 * FileFn still validates the JSON and enforces the upload policy.
 */
function readDeclaredSvgMediaType(text: string): string | undefined {
  let mimeType: unknown;
  try {
    mimeType = (JSON.parse(text) as { mimeType?: unknown } | null)?.mimeType;
  } catch {
    return undefined;
  }
  if (typeof mimeType !== "string" || mimeType.trim().toLowerCase() === SVG_MEDIA_TYPE) return undefined;
  return mimeType.split(";", 1)[0].trim().toLowerCase() === SVG_MEDIA_TYPE ? mimeType : undefined;
}

/**
 * Forwards one chunk per FileFn read without prefetching or teeing. Release
 * the source reader after each pull so FileFn can stop at its size cap
 * without leaving the incoming stream locked.
 */
function observeUploadInitBody(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      const reader = body.getReader();
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (total <= MAX_UPLOAD_INIT_BODY_BYTES) onText(text + decoder.decode());
          controller.close();
          return;
        }
        total += value.byteLength;
        text = total <= MAX_UPLOAD_INIT_BODY_BYTES
          ? text + decoder.decode(value, { stream: true })
          : "";
        controller.enqueue(value);
      } finally {
        reader.releaseLock();
      }
    }
  }, { highWaterMark: 0 });
}

/**
 * Maps the AuthFn session on a request to the FileFn principal, using the
 * session `actorId` as `principalId`. Unsafe methods go through
 * `authorizeMutation`, so a cookie session must carry its CSRF token. A
 * missing, expired, revoked or forged session, or the reserved FileFn
 * principal `anonymous`, resolves to null (401). A CSRF failure resolves to
 * 403. Every other error propagates: the `/files` routes
 * answer an AuthFn error, such as a region mismatch (409 with its redirect
 * details) or an unavailable placement directory (503), with its own status
 * and code, so neither is reported as a signed-out user. API keys act as
 * their owning user, and FileFn grants the owner every file permission, so
 * only a session holding every app scope for read and write (cookie
 * sessions, `*` and `nucleum` read and write keys) reaches `/files`; an
 * app-scoped, read-only or scopeless key gets 403.
 */
export function createAccountFileSessionResolver(
  auth: AccountFileAuth
): (request: Request) => Promise<FileFnPrincipal | null> {
  return async (request) => {
    try {
      const session = SAFE_METHODS.has(request.method.toUpperCase())
        ? await auth.provider.authenticate(request)
        : await auth.authorizeMutation(request);
      if (!session?.actorId || session.actorId === "anonymous") return null;
      if (!hasFullAppAccess(resolveAppScopeAccess(session))) {
        throw forbidden({ reason: "scope" });
      }
      return { principalId: session.actorId };
    } catch (error) {
      if (error instanceof AuthFnCsrfInvalidError) {
        throw forbidden({ reason: "csrf" });
      }
      if (SESSION_ABSENT_ERRORS.some((type) => error instanceof type)) {
        return null;
      }
      throw error;
    }
  };
}
