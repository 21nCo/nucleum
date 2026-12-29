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
  resolveAccountFullAccessActor,
  type AccountFullAccessAuth
} from "../auth/full-access-session.js";
import type { AccountFileProcessing } from "./processing.js";

/** Path prefix the account service mounts FileFn under. */
export const ACCOUNT_FILES_BASE_PATH = "/files";

const FILEFN_NAMESPACE = "filefn";

const SVG_MEDIA_TYPE = "image/svg+xml";

/** AuthFn operations FileFn needs to resolve the request principal. */
export type AccountFileAuth = AccountFullAccessAuth;

/** Dependencies for the account-service FileFn instance. */
export interface CreateAccountFileFnInput {
  /** AuthFn server whose sessions identify the FileFn principal. */
  auth: AccountFileAuth;
  /** Checks that a grantee still holds a regional account before authorizing a new write. */
  accountExists?: (principalId: string) => Promise<boolean>;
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
  const authorizer = createDefaultAuthorizer({
    db: wrapWithSchema(input.database, getSchema({ namespace: FILEFN_NAMESPACE })),
    namespace: FILEFN_NAMESPACE,
    adminRoles: []
  });
  return createFileFn({
    database: input.database,
    storage: input.storage,
    stores: input.stores,
    namespace: FILEFN_NAMESPACE,
    authorizer: {
      ...authorizer,
      async canWrite(file, ctx) {
        if (!(await authorizer.canWrite(file, ctx))) return false;
        if (file.ownerId === ctx.principalId) return true;
        try {
          return Boolean(ctx.principalId && await input.accountExists?.(ctx.principalId));
        } catch {
          return false;
        }
      }
    },
    policies: createNucleusPolicies().map((policy) => ({
      ...policy,
      storagePath: ({ fileId, versionId }) => `${fileId}/${versionId}`,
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
    const resolved = await resolveAccountFullAccessActor(auth, request);
    if (!resolved.ok) {
      if (resolved.reason === "unauthenticated") return null;
      throw forbidden({ reason: resolved.reason });
    }
    if (resolved.actorId === "anonymous") return null;
    return { principalId: resolved.actorId };
  };
}

/** Owner-scoped reads and clean-up of the FileFn tables, for purging a deleted account. */
export interface AccountOwnedFiles {
  /** The pending publication with the earliest expiry, if any. */
  findPendingPublication(ownerId: string): Promise<{ expiresAt: string } | null>;
  /** Ids of up to `limit` FileFn files `ownerId` owns, read by the owner index. */
  listFileIds(ownerId: string, limit: number): Promise<string[]>;
  /**
   * Clears up to `limit` settled uploads `ownerId` started, keeping anonymized
   * fences for FileFn's late completion sweep. Returns how many it handled.
   */
  purgeSettledUploads(ownerId: string, limit: number): Promise<number>;
}

interface SettledUpload {
  uploadSessionId: string;
  completionClaim?: string | null;
  completionPublication?: { fileDeleted?: boolean; fileDeletedAt?: string } | null;
}

/**
 * Creates owner-scoped access to the account service's FileFn tables. FileFn
 * offers no owner-scoped listing (its `listFiles` reads the region's whole
 * files table), so these read its schema directly, as the authorizer does.
 */
export function createAccountOwnedFiles(database: Adapter): AccountOwnedFiles {
  const files = wrapWithSchema(database, getSchema({ namespace: FILEFN_NAMESPACE }));
  return {
    async findPendingPublication(ownerId) {
      const [session] = await files.findMany<{ expiresAt: string }>({
        model: "uploadSessions",
        where: [
          { field: "ownerId", operator: "eq", value: ownerId },
          { field: "status", operator: "in", value: ["completing", "publishing"] }
        ],
        select: ["expiresAt"],
        orderBy: [{ field: "expiresAt", direction: "asc" }],
        namespace: FILEFN_NAMESPACE,
        limit: 1
      });
      return session ?? null;
    },
    async listFileIds(ownerId, limit) {
      const rows = await files.findMany<{ fileId: string }>({
        model: "files",
        where: [{ field: "ownerId", operator: "eq", value: ownerId }],
        namespace: FILEFN_NAMESPACE,
        limit
      });
      return rows.map((row) => row.fileId);
    },
    async purgeSettledUploads(ownerId, limit) {
      const query = {
        model: "uploadSessions",
        select: ["uploadSessionId", "completionClaim", "completionPublication"],
        namespace: FILEFN_NAMESPACE
      };
      const byOwner = { field: "ownerId", operator: "eq" as const, value: ownerId };
      const completed = await files.findMany<SettledUpload>({
        ...query,
        where: [byOwner, { field: "status", operator: "eq", value: "completed" }],
        limit
      });
      const refused = completed.length < limit ? await files.findMany<SettledUpload>({
        ...query,
        where: [
          byOwner,
          { field: "status", operator: "eq", value: "refused" },
          { field: "completionPublication", operator: "ne", value: null }
        ],
        limit: limit - completed.length
      }) : [];
      const fences = new Set(refused.map(({ uploadSessionId }) => uploadSessionId));
      for (const { uploadSessionId, completionClaim, completionPublication } of [...completed, ...refused]) {
        const bySession = [{ field: "uploadSessionId", operator: "eq" as const, value: uploadSessionId }];
        if (fences.has(uploadSessionId) || completionPublication?.fileDeleted || completionPublication?.fileDeletedAt) {
          await files.update({
            model: "uploadSessions", where: bySession, namespace: FILEFN_NAMESPACE,
            data: {
              ownerId: "", fileName: "", metadata: null, tenantId: null,
              idempotencyKey: null, idempotencyPayloadHash: null,
              uploadSessionToken: null, uploadSessionTokenHash: null
            }
          });
          continue;
        }
        await files.deleteMany({ model: "uploadParts", where: bySession, namespace: FILEFN_NAMESPACE });
        const removed = await files.deleteMany({
          model: "uploadSessions", namespace: FILEFN_NAMESPACE,
          where: [...bySession, { field: "completionClaim", operator: "eq", value: completionClaim ?? null }]
        });
        if (removed === 0) return limit;
      }
      return completed.length + refused.length;
    }
  };
}
