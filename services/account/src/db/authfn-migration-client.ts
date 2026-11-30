import {
  isVerifiedPostgresTarget,
  postgresUrlTarget
} from "@21n/file-processing/postgres-url";
import postgres, { type Options, type Sql } from "postgres";
import { devMigrationRootCa, pinnedCaCredentials } from "./postgres-security.js";

const INVALID = "AUTHFN_MIGRATION_DATABASE_URL_INVALID";
const TLS_PARAMETERS = ["sslmode", "sslrootcert", "ssl"];

/**
 * How `authfn:migrate` reaches the account database: a postgres.js URL (with
 * `ssl: "verify-full"` set explicitly when the URL asked for it through
 * `sslrootcert=system`, which is removed from the URL because postgres.js
 * would send it to the server as a startup parameter), or, on dev deploys
 * only, credentials that pin the database's root CA.
 */
export type AuthfnMigrationConnection =
  | { kind: "url"; url: string; ssl?: "verify-full" }
  | { kind: "pinned"; credentials: ReturnType<typeof pinnedCaCredentials> };

/**
 * Validates `DATABASE_URL` for the AuthFn migration under the rule postgres.js
 * itself applies (`postgresUrlTarget`): a postgres protocol, no repeated TLS
 * parameter, `sslrootcert` only as the exact value `system`, and then either
 * certificate-verifying TLS or only loopback hosts. On a dev deploy with a
 * pinned CA (`AUTHFN_DEPLOY_ENVIRONMENT=dev`, `AUTHFN_DEV_ROOT_CA_PEM`) the
 * URL must name exactly one host, which the pinned credentials then use.
 * Throws before any connection exists.
 */
export function authfnMigrationConnection(
  env: Record<string, string | undefined>
): AuthfnMigrationConnection {
  const value = env.DATABASE_URL?.trim();
  if (!value) {
    throw new Error(`${INVALID}: DATABASE_URL is required for AuthFn migrations`);
  }
  let target: ReturnType<typeof postgresUrlTarget>;
  try {
    target = postgresUrlTarget(value);
  } catch {
    throw new Error(`${INVALID}: DATABASE_URL must be a valid URL`);
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol)) {
    throw new Error(`${INVALID}: DATABASE_URL must use the postgres protocol`);
  }
  for (const name of TLS_PARAMETERS) {
    if (target.searchParams.getAll(name).length > 1) {
      throw new Error(`${INVALID}: DATABASE_URL must not repeat TLS parameters`);
    }
  }
  const sslRootCert = target.searchParams.get("sslrootcert");
  if (sslRootCert !== null && sslRootCert !== "system") {
    throw new Error(
      `${INVALID}: DATABASE_URL supports sslrootcert only as the exact lowercase value system`
    );
  }

  const rootCa = devMigrationRootCa({
    DATAFN_DEPLOY_ENVIRONMENT: env.AUTHFN_DEPLOY_ENVIRONMENT,
    DATAFN_DEV_ROOT_CA_PEM: env.AUTHFN_DEV_ROOT_CA_PEM
  });
  if (rootCa) {
    if (target.hosts.length !== 1 || target.hosts[0] !== new URL(value).hostname) {
      throw new Error(`${INVALID}: a dev DATABASE_URL with a pinned CA must name exactly one host`);
    }
    return { kind: "pinned", credentials: pinnedCaCredentials(value, rootCa) };
  }

  if (!isVerifiedPostgresTarget(target)) {
    throw new Error(
      `${INVALID}: a remote DATABASE_URL must use sslmode=verify-full, ssl=verify-full or sslrootcert=system (exact lowercase values), unless every host is loopback`
    );
  }
  return {
    kind: "url",
    url: withoutSslRootCert(value),
    ...(target.ssl === "verify-full" ? { ssl: "verify-full" as const } : {})
  };
}

/**
 * Builds the postgres.js client for `connection` and checks the options
 * postgres.js actually parsed before returning it: no `sslrootcert` startup
 * parameter, and either `ssl=verify-full`, only loopback hosts, or (pinned)
 * one host with the pinned CA. postgres.js connects lazily, so nothing
 * connects unless the check passes.
 */
export function openAuthfnMigrationClient(
  connection: AuthfnMigrationConnection,
  options: Options<Record<string, never>>
): Sql {
  const sql =
    connection.kind === "url"
      ? postgres(connection.url, {
          ...options,
          ...(connection.ssl ? { ssl: connection.ssl } : {})
        })
      : postgres({ ...connection.credentials, ...options });
  const parsed = sql.options as unknown as {
    host: string[];
    ssl: unknown;
    connection: Record<string, unknown>;
  };
  const pinned =
    connection.kind === "pinned" &&
    parsed.host.length === 1 &&
    typeof parsed.ssl === "object" &&
    parsed.ssl !== null &&
    "ca" in parsed.ssl;
  const verified =
    connection.kind === "url" &&
    isVerifiedPostgresTarget({ hosts: parsed.host, ssl: parsed.ssl });
  if ("sslrootcert" in parsed.connection || !(pinned || verified)) {
    void sql.end({ timeout: 0 }).catch(() => undefined);
    throw new Error(
      `${INVALID}: postgres.js would connect to the AuthFn database without certificate verification or with an unsupported startup parameter`
    );
  }
  return sql;
}

/** Removes `sslrootcert` from the query string only, leaving the authority untouched. */
function withoutSslRootCert(value: string): string {
  const queryStart = value.indexOf("?");
  if (queryStart === -1) return value;
  const params = new URLSearchParams(value.slice(queryStart + 1));
  if (!params.has("sslrootcert")) return value;
  params.delete("sslrootcert");
  const query = params.toString();
  return query ? `${value.slice(0, queryStart)}?${query}` : value.slice(0, queryStart);
}
