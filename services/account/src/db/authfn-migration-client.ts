import {
  isVerifiedPostgresTarget,
  postgresUrlTarget
} from "@21n/file-processing/postgres-url";
import postgres, { type Options, type Sql } from "postgres";
import { devMigrationRootCa, pinnedCaCredentials } from "./postgres-security.js";

const INVALID = "AUTHFN_MIGRATION_DATABASE_URL_INVALID";
const TLS_PARAMETERS = ["sslmode", "sslrootcert", "ssl"];

/**
 * How `authfn:migrate` reaches the account database: a URL, or, on dev
 * deploys only, credentials that pin the database's root CA. A URL that asks
 * for certificate verification is rewritten to carry only
 * `sslmode=verify-full`, which postgres.js and drizzle-kit's drivers both
 * read as verifying TLS; `sslrootcert=system` is removed because postgres.js
 * would send it to the server as a startup parameter.
 */
export type AuthfnMigrationConnection =
  | { kind: "url"; url: string }
  | { kind: "pinned"; credentials: ReturnType<typeof pinnedCaCredentials> };

/**
 * Validates `DATABASE_URL` for the AuthFn migration under the rule postgres.js
 * itself applies (`postgresUrlTarget`): a postgres protocol with an authority
 * whose every host is a plain hostname with at most a numeric port (so
 * postgres.js cannot fall back to localhost or `PGHOST`), no repeated TLS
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
  requireHostAuthority(value);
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
  return { kind: "url", url: target.ssl === "verify-full" ? verifyFullUrl(value) : value };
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
      ? postgres(connection.url, options)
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

/**
 * Refuses a URL whose authority postgres.js would not read as explicit hosts:
 * postgres.js takes the text between `://` and the first `/` or `?`, after
 * its first `@`, splits it on commas and cuts each entry at `:`. An empty
 * host, a non-numeric port or an entry with more than one `:` (such as an
 * IPv6 literal, which postgres.js cannot parse) is refused.
 */
function requireHostAuthority(value: string): void {
  const authority = /^postgres(?:ql)?:\/\/([^/?]*)/i.exec(value)?.[1];
  let hosts: string;
  try {
    hosts = decodeURIComponent((authority ?? "").slice((authority ?? "").indexOf("@") + 1));
  } catch {
    hosts = "";
  }
  const valid =
    authority !== undefined &&
    hosts.split(",").every((entry) => {
      const [host, port, ...rest] = entry.split(":");
      const portNumber = Number(port);
      return (
        /^[A-Za-z0-9._-]+$/.test(host) &&
        rest.length === 0 &&
        (port === undefined || (/^\d{1,5}$/.test(port) && portNumber > 0 && portNumber < 65536))
      );
    });
  if (!valid) {
    throw new Error(
      `${INVALID}: DATABASE_URL must be postgres://[user@]host[:port][,host[:port]...]/database with a hostname and a numeric port for every host`
    );
  }
}

/**
 * Rewrites the query string only, leaving the authority untouched: removes
 * `sslrootcert` and `ssl` and sets `sslmode=verify-full`.
 */
function verifyFullUrl(value: string): string {
  const queryStart = value.indexOf("?");
  const params = new URLSearchParams(queryStart === -1 ? "" : value.slice(queryStart + 1));
  params.delete("sslrootcert");
  params.delete("ssl");
  params.set("sslmode", "verify-full");
  return `${queryStart === -1 ? value : value.slice(0, queryStart)}?${params.toString()}`;
}
