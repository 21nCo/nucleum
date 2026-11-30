import { isIP } from "node:net";
import {
  isVerifiedPostgresTarget,
  postgresUrlTarget
} from "@21n/file-processing/postgres-url";
import postgres, { type Options, type Sql } from "postgres";
import { devMigrationRootCa, pinnedCaCredentials } from "./postgres-security.js";

const INVALID = "AUTHFN_MIGRATION_DATABASE_URL_INVALID";
const DEFAULT_PORT = 5432;
const DATABASE_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * The only `DATABASE_URL` query parameters `authfn:migrate` accepts: the TLS
 * settings, and `application_name`, which postgres.js sends at startup but
 * which only labels the session in `pg_stat_activity`. postgres.js copies
 * every other unknown key into the startup message (`user`, `database`,
 * `options` and the rest), where it would override the validated target or
 * the session settings, and reads its known keys (`target_session_attrs`,
 * `prepare` and the rest) as client options.
 */
const ALLOWED_QUERY_PARAMETERS = new Set(["sslmode", "ssl", "sslrootcert", "application_name"]);

/** The only startup parameter postgres.js may send besides the target `user` and `database`. */
const ALLOWED_STARTUP_PARAMETERS = new Set(["application_name"]);

/**
 * The server postgres.js must reach: every host with its port, the database
 * and the user, all read from `DATABASE_URL` and handed to postgres.js as
 * explicit options, so no `PGHOST`, `PGPORT`, `PGDATABASE` or `PGUSER`
 * fallback can apply.
 */
export interface AuthfnMigrationTarget {
  hosts: string[];
  ports: number[];
  database: string;
  user: string;
}

/**
 * How `authfn:migrate` reaches the account database: a URL with
 * certificate-verifying TLS (`tls: "verify-full"`) or a loopback URL, or, on
 * dev deploys only, credentials that pin the database's root CA. A verifying
 * URL is rewritten to carry only `sslmode=verify-full`, which drizzle-kit's
 * drivers read as verifying TLS; `sslrootcert=system` is removed because
 * postgres.js would send it to the server as a startup parameter.
 */
export type AuthfnMigrationConnection =
  | { kind: "url"; url: string; tls: "verify-full" | "loopback"; target: AuthfnMigrationTarget }
  | { kind: "pinned"; credentials: ReturnType<typeof pinnedCaCredentials>; target: AuthfnMigrationTarget };

/**
 * Validates `DATABASE_URL` for the AuthFn migration under the rule postgres.js
 * itself applies (`postgresUrlTarget`): a postgres protocol with an authority
 * whose every host is a plain hostname with at most a numeric port (so
 * postgres.js cannot fall back to localhost or `PGHOST`), a user and a
 * database name read as postgres.js reads them, only the query parameters in
 * `ALLOWED_QUERY_PARAMETERS`, none of them repeated, `sslrootcert` only as
 * the exact value `system`, and then either certificate-verifying TLS to hostnames (an
 * IP literal is refused, because postgres.js sends no TLS server name for it
 * and the certificate would be checked against `localhost`) or only loopback
 * hosts. On a dev deploy with a pinned CA (`AUTHFN_DEPLOY_ENVIRONMENT=dev`,
 * `AUTHFN_DEV_ROOT_CA_PEM`) the URL must name exactly one host, which the
 * pinned credentials then use. Throws before any connection exists.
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
  const explicit = explicitTarget(value, target.hosts);
  const names = [...target.searchParams.keys()];
  const unsupported = names.filter((name) => !ALLOWED_QUERY_PARAMETERS.has(name));
  if (unsupported.length > 0) {
    throw new Error(
      `${INVALID}: DATABASE_URL supports only the query parameters ${[...ALLOWED_QUERY_PARAMETERS].join(", ")}; remove: ${[...new Set(unsupported)].join(", ")}`
    );
  }
  if (new Set(names).size !== names.length) {
    throw new Error(`${INVALID}: DATABASE_URL must not repeat a query parameter`);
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
    if (explicit.hosts.length !== 1 || explicit.hosts[0] !== new URL(value).hostname) {
      throw new Error(`${INVALID}: a dev DATABASE_URL with a pinned CA must name exactly one host`);
    }
    return { kind: "pinned", credentials: pinnedCaCredentials(value, rootCa), target: explicit };
  }

  if (!isVerifiedPostgresTarget(target)) {
    throw new Error(
      `${INVALID}: a remote DATABASE_URL must use sslmode=verify-full, ssl=verify-full or sslrootcert=system (exact lowercase values), unless every host is loopback`
    );
  }
  if (target.ssl !== "verify-full") {
    return { kind: "url", url: value, tls: "loopback", target: explicit };
  }
  if (explicit.hosts.some((host) => isIP(host) !== 0)) {
    throw new Error(
      `${INVALID}: a DATABASE_URL with certificate verification must name its hosts by DNS name, not IP address`
    );
  }
  return { kind: "url", url: verifyFullUrl(value), tls: "verify-full", target: explicit };
}

/**
 * Builds the postgres.js client for `connection` with the validated target
 * and explicit TLS options, then checks the options postgres.js actually
 * parsed before returning it. A verifying connection gets
 * `ssl: { rejectUnauthorized: true }` (postgres.js leaves `rejectUnauthorized`
 * unset for `ssl: "verify-full"`, so `NODE_TLS_REJECT_UNAUTHORIZED=0` would
 * turn the check off) with Node's hostname check against each host's TLS
 * server name; a pinned one keeps its CA and gets `rejectUnauthorized: true`.
 * The parsed hosts and ports must equal the target, and so must the user and
 * database postgres.js sends at startup, which its StartupMessage computes as
 * `Object.assign({ user, database }, options.connection)`; `options.connection`
 * may carry only `ALLOWED_STARTUP_PARAMETERS`. postgres.js connects lazily,
 * so nothing connects unless the check passes.
 */
export function openAuthfnMigrationClient(
  connection: AuthfnMigrationConnection,
  options: Options<Record<string, never>>
): Sql {
  const { target } = connection;
  const explicit = {
    host: target.hosts,
    port: target.ports,
    database: target.database,
    user: target.user
  } as unknown as Options<Record<string, never>>;
  let sql: Sql;
  if (connection.kind === "pinned") {
    sql = postgres({
      ...connection.credentials,
      ...options,
      ...explicit,
      ssl: { ...connection.credentials.ssl, rejectUnauthorized: true }
    });
  } else if (connection.tls === "verify-full") {
    sql = postgres(connection.url, { ...options, ...explicit, ssl: { rejectUnauthorized: true } });
  } else {
    sql = postgres(connection.url, { ...options, ...explicit });
  }
  if (!parsedOptionsMatch(connection, sql.options as unknown as ParsedOptions)) {
    void sql.end({ timeout: 0 }).catch(() => undefined);
    throw new Error(
      `${INVALID}: postgres.js would connect to the AuthFn database without certificate verification, to another target, or with an unsupported startup parameter`
    );
  }
  return sql;
}

/** The postgres.js options `parsedOptionsMatch` reads. */
interface ParsedOptions {
  host: string[];
  port: number[];
  database: string;
  user: string;
  ssl: unknown;
  connection: Record<string, unknown>;
}

/** Whether postgres.js parsed exactly the validated target and the TLS options its connection kind requires. */
function parsedOptionsMatch(connection: AuthfnMigrationConnection, parsed: ParsedOptions): boolean {
  const { target } = connection;
  const startup: Record<string, unknown> = Object.assign(
    { user: parsed.user, database: parsed.database },
    parsed.connection
  );
  const sameTarget =
    sameList(parsed.host, target.hosts) &&
    sameList(parsed.port, target.ports) &&
    parsed.database === target.database &&
    parsed.user === target.user &&
    startup.database === target.database &&
    startup.user === target.user;
  const startupKeysAllowed = Object.keys(parsed.connection).every((key) => ALLOWED_STARTUP_PARAMETERS.has(key));
  if (!sameTarget || !startupKeysAllowed) return false;
  const ssl = typeof parsed.ssl === "object" && parsed.ssl !== null ? (parsed.ssl as Record<string, unknown>) : null;
  if (connection.kind === "pinned") {
    return parsed.host.length === 1 && ssl !== null && ssl.rejectUnauthorized === true && "ca" in ssl;
  }
  if (connection.tls === "verify-full") {
    return (
      ssl !== null &&
      ssl.rejectUnauthorized === true &&
      !("ca" in ssl) &&
      !("checkServerIdentity" in ssl) &&
      !("servername" in ssl) &&
      parsed.host.every((host) => isIP(host) === 0)
    );
  }
  return isVerifiedPostgresTarget({ hosts: parsed.host, ssl: false });
}

function sameList(actual: readonly unknown[], expected: readonly unknown[]): boolean {
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

/**
 * Reads the target postgres.js would derive from `value`, refusing a URL it
 * would complete from the environment or read differently. postgres.js takes
 * the text between `://` and the first `/` or `?`, after its first `@`,
 * splits it on commas and cuts each entry at `:`; it takes the user and the
 * database from the URL with that list replaced by its first entry. An empty
 * host, a non-numeric port, an entry with more than one `:` (such as an IPv6
 * literal, which postgres.js cannot parse), a missing user or an empty
 * database is refused. postgres.js gives a host without a port the first
 * host's port, so a host list must name a port on every host or on none. The
 * user is the percent-decoded URL user and the database the raw path, as
 * postgres.js reads them; the database must be a plain name (letters, digits,
 * `_`, `.`, `-`) so no percent-encoding can make another reader of the URL
 * see a different database. The hosts are `postgresUrlTarget`'s, and each
 * must equal its entry here, so the two readings of the authority cannot
 * disagree.
 */
function explicitTarget(value: string, targetHosts: readonly string[]): AuthfnMigrationTarget {
  const authority = /^postgres(?:ql)?:\/\/([^/?]*)/i.exec(value)?.[1];
  let hostList: string;
  try {
    hostList = decodeURIComponent((authority ?? "").slice((authority ?? "").indexOf("@") + 1));
  } catch {
    hostList = "";
  }
  const entries = hostList.split(",").map((entry) => {
    const [host, port, ...rest] = entry.split(":");
    const portNumber = Number(port);
    const valid =
      /^[A-Za-z0-9._-]+$/.test(host) &&
      rest.length === 0 &&
      (port === undefined || (/^\d{1,5}$/.test(port) && portNumber > 0 && portNumber < 65536));
    return valid ? { host, port: port === undefined ? null : portNumber } : null;
  });
  if (authority === undefined || entries.some((entry) => entry === null)) {
    throw new Error(
      `${INVALID}: DATABASE_URL must be postgres://user@host[:port][,host[:port]...]/database with a hostname and a numeric port for every host`
    );
  }
  if (new Set(entries.map((entry) => entry!.port === null)).size > 1) {
    throw new Error(`${INVALID}: DATABASE_URL must name a port on every host or on none`);
  }
  const hosts = [...targetHosts];
  if (!sameList(entries.map((entry) => entry!.host), hosts)) {
    throw new Error(`${INVALID}: DATABASE_URL hosts are read differently by postgres.js`);
  }
  const firstHostUrl = new URL(value.replace(hostList, hostList.split(",")[0]));
  const user = decodeURIComponent(firstHostUrl.username);
  const database = firstHostUrl.pathname.slice(1);
  if (!user || !database) {
    throw new Error(`${INVALID}: DATABASE_URL must name a user and a database`);
  }
  if (!DATABASE_NAME.test(database)) {
    throw new Error(
      `${INVALID}: DATABASE_URL must name the database with letters, digits, _, . or - only, without percent-encoding`
    );
  }
  return { hosts, ports: entries.map((entry) => entry!.port ?? DEFAULT_PORT), database, user };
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
