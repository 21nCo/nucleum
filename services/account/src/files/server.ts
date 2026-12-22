import {
  createDefaultAuthorizer,
  createFileFn,
  createNucleusPolicies,
  forbidden,
  getSchema,
  type FileFn,
  type FileFnPrincipal,
  type FileFnRuntime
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
    policies: createNucleusPolicies().map((policy) => ({
      ...policy,
      contentTypes: policy.contentTypes?.concat(SVG_MEDIA_TYPE)
    })),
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

/** Owner-scoped reads and clean-up of the FileFn tables, for purging a deleted account. */
export interface AccountOwnedFiles {
  /** Ids of up to `limit` FileFn files `ownerId` owns, read by the owner index. */
  listFileIds(ownerId: string, limit: number): Promise<string[]>;
  /**
   * Deletes up to `limit` completed upload sessions `ownerId` started, with
   * their parts, and returns how many it deleted. Their objects belong to file
   * versions, which file deletion removes; open sessions keep their objects
   * and are left to FileFn's expiry sweep.
   */
  deleteCompletedUploads(ownerId: string, limit: number): Promise<number>;
}

/**
 * Creates owner-scoped access to the account service's FileFn tables. FileFn
 * offers no owner-scoped listing (its `listFiles` reads the region's whole
 * files table), so these read its schema directly, as the authorizer does.
 */
export function createAccountOwnedFiles(database: Adapter): AccountOwnedFiles {
  const files = wrapWithSchema(database, getSchema({ namespace: FILEFN_NAMESPACE }));
  return {
    async listFileIds(ownerId, limit) {
      const rows = await files.findMany<{ fileId: string }>({
        model: "files",
        where: [{ field: "ownerId", operator: "eq", value: ownerId }],
        namespace: FILEFN_NAMESPACE,
        limit
      });
      return rows.map((row) => row.fileId);
    },
    async deleteCompletedUploads(ownerId, limit) {
      const sessions = await files.findMany<{ uploadSessionId: string }>({
        model: "uploadSessions",
        where: [
          { field: "ownerId", operator: "eq", value: ownerId },
          { field: "status", operator: "eq", value: "completed" }
        ],
        select: ["uploadSessionId"],
        namespace: FILEFN_NAMESPACE,
        limit
      });
      for (const { uploadSessionId } of sessions) {
        const bySession = [{ field: "uploadSessionId", operator: "eq" as const, value: uploadSessionId }];
        await files.deleteMany({ model: "uploadParts", where: bySession, namespace: FILEFN_NAMESPACE });
        await files.deleteMany({ model: "uploadSessions", where: bySession, namespace: FILEFN_NAMESPACE });
      }
      return sessions.length;
    }
  };
}
