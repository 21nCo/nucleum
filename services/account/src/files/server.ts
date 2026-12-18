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

/** The SVG media type, with parameters, that the current upload init declares. */
const declaredSvgMediaType = new AsyncLocalStorage<string>();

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
 * through `image/*`. The declared type reaches FileFn unchanged, so it is
 * stored and fingerprinted for keyed replay as sent.
 */
export async function handleAccountFileRequest(fileFn: FileFn, request: Request): Promise<Response | null> {
  const declared = await readDeclaredSvgMediaType(request);
  if (!declared) return fileFn.router.handle(request);
  return declaredSvgMediaType.run(declared, () => fileFn.router.handle(request));
}

/** A policy whose allowed types also name SVG, and the SVG type with parameters an upload init declares. */
function admitSvgUploads(policy: Policy): Policy {
  const contentTypes = policy.contentTypes?.concat(SVG_MEDIA_TYPE);
  return {
    ...policy,
    get contentTypes() {
      const declared = declaredSvgMediaType.getStore();
      return declared && contentTypes ? contentTypes.concat(declared) : contentTypes;
    }
  };
}

/**
 * Returns the `mimeType` of an upload init body when its essence is SVG and it
 * carries parameters, read from a copy of the body within FileFn's JSON size
 * cap. Any other request, or a body FileFn would refuse, returns null.
 */
async function readDeclaredSvgMediaType(request: Request): Promise<string | null> {
  if (request.method.toUpperCase() !== "POST" || new URL(request.url).pathname !== UPLOAD_INIT_PATH) {
    return null;
  }
  const text = await readTextWithin(request.clone().body, MAX_UPLOAD_INIT_BODY_BYTES);
  let mimeType: unknown;
  try {
    mimeType = text === null ? null : (JSON.parse(text) as { mimeType?: unknown } | null)?.mimeType;
  } catch {
    return null;
  }
  if (typeof mimeType !== "string" || mimeType.trim().toLowerCase() === SVG_MEDIA_TYPE) return null;
  return mimeType.split(";", 1)[0].trim().toLowerCase() === SVG_MEDIA_TYPE ? mimeType : null;
}

/**
 * Reads a body as text, or returns null without reading further once it
 * passes `maxBytes`. The body is a tee branch of the request FileFn still has
 * to read, and cancelling one branch settles only once the other is also
 * cancelled or drained, so the cancellation is not awaited.
 */
async function readTextWithin(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string | null> {
  const reader = body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    total += next.value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(next.value, { stream: true });
  }
  return text + decoder.decode();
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
