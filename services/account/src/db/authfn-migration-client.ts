import { isIP } from "node:net";
import {
  isVerifiedPostgresTarget,
  postgresUrlTarget
} from "@21n/file-processing/postgres-url";
import { getTableName, type Table } from "drizzle-orm";
import postgres, { type Options, type Sql } from "postgres";
import * as authfnTables from "./generated/authfn-schema.js";
import { devMigrationRootCa } from "./postgres-security.js";

const INVALID = "AUTHFN_MIGRATION_DATABASE_URL_INVALID";
const SESSION = "AUTHFN_MIGRATION_SESSION_TARGET_MISMATCH";
const SCHEMA_CONFLICT = "AUTHFN_MIGRATION_SCHEMA_CONFLICT";
/** The physical AuthFn table names of the generated schema. */
const AUTHFN_TABLE_NAMES = Object.values(authfnTables).map((table) => getTableName(table as Table));
const DEFAULT_PORT = 5432;
/**
 * A user or database name: no percent-encoding, separator or control character
 * can survive it, and it is not made only of dots (WHATWG URL, and so
 * postgres.js, normalizes a `/.` or `/..` path to an empty database).
 */
const NAME = /^(?=.*\w)[\w.-]+$/;
const HOST = /^[A-Za-z0-9.-]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** The TLS settings; postgres.js copies any other query key into the startup message or its options. */
const QUERY_KEYS = new Set(["sslmode", "ssl", "sslrootcert"]);

/** The session label `authfn:migrate` sends; the only startup parameter besides `user` and `database`. */
export const AUTHFN_MIGRATION_APPLICATION_NAME = "authfn-migrate";
/** The longest any lock wait on the migration session may take (the advisory lock and DDL locks on live AuthFn tables). */
export const AUTHFN_MIGRATION_LOCK_TIMEOUT = "10s";
/** The longest one migration statement may run, so a slow index build fails and rolls back instead of holding its locks. */
export const AUTHFN_MIGRATION_STATEMENT_TIMEOUT = "30s";
/** The advisory lock key that serializes `authfn:migrate` runs against one database. */
export const AUTHFN_MIGRATION_LOCK_KEY = "nucleus_account authfn migrations";

/**
 * The one reading of `DATABASE_URL` that `authfn:migrate` uses: a single
 * host, its port, the user, password and database, and how TLS is checked.
 * The postgres.js client is built from these fields alone, never from a URL.
 */
export interface AuthfnMigrationTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** `verify-full`: CA and hostname checked; `pinned`: dev only, chain checked against `ca`; `loopback`: no TLS. */
  tls: "verify-full" | "pinned" | "loopback";
  ca?: string;
}

/**
 * Parses `DATABASE_URL` for the AuthFn migration, once:
 * `postgres[ql]://<user>@<host>[:<port>]/<database>[?query]`, where the
 * user may be followed by a colon and a password, with exactly one host (a DNS name or a loopback address, no comma list), a numeric port
 * 1-65535, a user and a database made of letters, digits, `_`, `.` and `-`
 * with at least one letter, digit or `_` (the database read raw, so no percent-encoding), a password without
 * control characters, no fragment, and only the query keys `sslmode`, `ssl`
 * and `sslrootcert`, none repeated, `sslrootcert` only as the exact value
 * `system`. TLS follows the rule postgres.js applies to the same URL
 * (`postgresUrlTarget`, `isVerifiedPostgresTarget`): `verify-full` (by
 * `sslmode`, `ssl` or `sslrootcert=system`) to a DNS name, or no TLS to
 * `localhost` or `127.0.0.1`. On a dev deploy with a pinned CA
 * (`AUTHFN_DEPLOY_ENVIRONMENT=dev`, `AUTHFN_DEV_ROOT_CA_PEM`) the chain is
 * checked against that CA instead. Throws before any connection exists.
 */
export function parseAuthfnDatabaseUrl(env: Record<string, string | undefined>): AuthfnMigrationTarget {
  const value = env.DATABASE_URL?.trim();
  if (!value) throw invalid("DATABASE_URL is required for AuthFn migrations");
  if (CONTROL.test(value) || value.includes("#")) {
    throw invalid("DATABASE_URL must not contain a fragment or a control character");
  }
  const match = /^(postgres(?:ql)?):\/\/([^@/?]*)@([^@/?]*)\/([^?]*)(?:\?(.*))?$/i.exec(value);
  if (!match) {
    throw invalid("DATABASE_URL must be postgres://<user>@<host>[:<port>]/<database> (a password may follow the user after a colon) with one @ and one host");
  }
  const [, , userinfo, hostPort, database, query = ""] = match;
  const { user, password } = parseUserinfo(userinfo, database);
  const { host, port } = parseHostPort(hostPort);
  const tls = readTlsQuery(value, query, host);
  const target = { host, port, user, password, database };

  const ca = devMigrationRootCa({
    DATAFN_DEPLOY_ENVIRONMENT: env.AUTHFN_DEPLOY_ENVIRONMENT,
    DATAFN_DEV_ROOT_CA_PEM: env.AUTHFN_DEV_ROOT_CA_PEM
  });
  if (ca) return { ...target, tls: "pinned", ca };
  return { ...target, tls: tlsMode(tls, host) };
}

/** The user and password of the URL's userinfo, and a check that the user and the raw database are plain names. */
function parseUserinfo(userinfo: string, database: string): { user: string; password: string } {
  const [rawUser, ...rawPassword] = userinfo.split(":");
  const user = decode(rawUser);
  const password = decode(rawPassword.join(":"));
  if (!NAME.test(user) || !NAME.test(database)) {
    throw invalid("DATABASE_URL must name a user and a database with letters, digits, _, . or - only (not only dots), without percent-encoding in the database");
  }
  if (CONTROL.test(password)) throw invalid("DATABASE_URL must not carry a control character in the password");
  return { user, password };
}

/** One host by DNS name or IPv4 address and a numeric port 1-65535 (5432 when absent). */
function parseHostPort(hostPort: string): { host: string; port: number } {
  const hostMatch = /^([^:]+)(?::(\d{1,5}))?$/.exec(hostPort);
  const host = hostMatch?.[1] ?? "";
  const port = hostMatch?.[2] === undefined ? DEFAULT_PORT : Number(hostMatch[2]);
  if (!HOST.test(host) || port < 1 || port > 65535) {
    throw invalid("DATABASE_URL must name exactly one host by DNS name or IPv4 address, with a numeric port 1-65535");
  }
  return { host, port };
}

/**
 * postgres.js's reading of `value` (`postgresUrlTarget`), checked against the
 * query allowlist. The allowlist reads the same query parameters that decide
 * TLS, so a query the two readings split differently (such as
 * `??sslmode=...`) is refused. Errors name the problem by count only, never
 * URL content.
 */
function readTlsQuery(value: string, query: string, host: string): ReturnType<typeof postgresUrlTarget> {
  let tls: ReturnType<typeof postgresUrlTarget>;
  try {
    tls = postgresUrlTarget(value);
  } catch {
    throw invalid("DATABASE_URL must be a valid URL");
  }
  const keys = [...tls.searchParams.keys()];
  const unsupported = new Set(keys.filter((key) => !QUERY_KEYS.has(key))).size;
  if (query.startsWith("?") || unsupported > 0) {
    throw invalid(`DATABASE_URL has ${Math.max(unsupported, 1)} unsupported query parameter(s); it supports only ${[...QUERY_KEYS].join(", ")}`);
  }
  if (new Set(keys).size !== keys.length) throw invalid("DATABASE_URL must not repeat a query parameter");
  if (!["postgres:", "postgresql:"].includes(tls.protocol) || tls.hosts.length !== 1 || tls.hosts[0] !== host) {
    throw invalid("DATABASE_URL is read differently by postgres.js");
  }
  const sslRootCert = tls.searchParams.get("sslrootcert");
  if (sslRootCert !== null && sslRootCert !== "system") {
    throw invalid("DATABASE_URL supports sslrootcert only as the exact lowercase value system");
  }
  return tls;
}

/** `verify-full` to a DNS name, or no TLS to a loopback host, as postgres.js reads the URL. */
function tlsMode(tls: ReturnType<typeof postgresUrlTarget>, host: string): "verify-full" | "loopback" {
  if (tls.ssl === "verify-full") {
    if (isIP(host) !== 0 || !/[A-Za-z]/.test(host)) {
      throw invalid("a DATABASE_URL with certificate verification must name its host by DNS name, not IP address");
    }
    return "verify-full";
  }
  if (!isVerifiedPostgresTarget(tls)) {
    throw invalid("a remote DATABASE_URL must use sslmode=verify-full, ssl=verify-full or sslrootcert=system (exact lowercase values)");
  }
  if (tls.ssl !== false) {
    throw invalid("a loopback DATABASE_URL supports only verify-full or no TLS parameter");
  }
  return "loopback";
}

/** The session settings `authfn:migrate` may add; the target, TLS and startup parameters come from the target alone. */
export type AuthfnSessionOptions = Pick<
  Options<Record<string, never>>,
  "max" | "idle_timeout" | "max_lifetime" | "connect_timeout" | "onnotice" | "onclose"
>;
const SESSION_KEYS = ["max", "idle_timeout", "max_lifetime", "connect_timeout", "onnotice", "onclose"] as const;

/**
 * The postgres.js options for `target`, built only from its fields (no URL),
 * so no `PG*` variable, URL query key or second parse can change the host,
 * port, user, database, password or TLS. Certificate checks are set on the
 * client (`rejectUnauthorized: true`), so `NODE_TLS_REJECT_UNAUTHORIZED`
 * cannot turn them off; a pinned dev connection checks the chain against its
 * CA and skips only the hostname. `target_session_attrs: "read-write"` is set
 * because the migration needs a writable primary and so `PGTARGETSESSIONATTRS`
 * cannot apply. Only the `AuthfnSessionOptions` keys of `session` are kept,
 * so no alias (`hostname`, `pass`, `path`, `socket` and the rest) can
 * override the target.
 */
export function authfnMigrationClientOptions(
  target: AuthfnMigrationTarget,
  session: AuthfnSessionOptions = {}
): Options<Record<string, never>> {
  const ssl = clientTls(target);
  const settings = Object.fromEntries(
    SESSION_KEYS.filter((key) => session[key] !== undefined).map((key) => [key, session[key]])
  ) as AuthfnSessionOptions;
  return {
    ...settings,
    host: target.host,
    port: target.port,
    user: target.user,
    password: () => target.password,
    database: target.database,
    ssl,
    target_session_attrs: "read-write",
    connection: { application_name: AUTHFN_MIGRATION_APPLICATION_NAME }
  };
}

/** The postgres.js `ssl` option for the target's TLS mode. */
function clientTls(target: AuthfnMigrationTarget): Options<Record<string, never>>["ssl"] {
  if (target.tls === "verify-full") return { rejectUnauthorized: true };
  if (target.tls === "pinned") return { ca: target.ca, checkServerIdentity: () => undefined, rejectUnauthorized: true };
  return false;
}

/**
 * Builds the migration client from `target` and checks what postgres.js made
 * of the options before returning it. postgres.js connects lazily, so nothing
 * connects unless the check passes.
 */
export function openAuthfnMigrationClient(
  target: AuthfnMigrationTarget,
  session: AuthfnSessionOptions = {}
): Sql {
  const sql = postgres(authfnMigrationClientOptions(target, session));
  const parsed = sql.options as unknown as {
    host: string[];
    port: number[];
    user: string;
    database: string;
    ssl: unknown;
    connection: Record<string, unknown>;
  };
  const ssl = parsed.ssl as { rejectUnauthorized?: unknown } | false;
  const matches =
    parsed.host.length === 1 &&
    parsed.host[0] === target.host &&
    parsed.port.length === 1 &&
    parsed.port[0] === target.port &&
    parsed.user === target.user &&
    parsed.database === target.database &&
    Object.keys(parsed.connection).join() === "application_name" &&
    parsed.connection.application_name === AUTHFN_MIGRATION_APPLICATION_NAME &&
    (target.tls === "loopback" ? ssl === false : ssl !== false && ssl.rejectUnauthorized === true);
  if (!matches) {
    void sql.end({ timeout: 0 }).catch(() => undefined);
    throw invalid("postgres.js would connect to the AuthFn database differently from DATABASE_URL");
  }
  return sql;
}

/**
 * Proves on the session itself that it reached `target`: the server's
 * `current_database()` and `session_user` must equal the parsed database and
 * user, and a non-loopback session must be encrypted (`pg_stat_ssl`). Every
 * catalog object and operator is named in `pg_catalog`, so no schema on the
 * role's `search_path` can stand in for it, whether or not the path is
 * pinned. Throws on any mismatch.
 */
export async function assertAuthfnSessionTarget(sql: Sql, target: AuthfnMigrationTarget): Promise<void> {
  const [row] = await sql<{ database: string; user: string; ssl: boolean | null }[]>`
    SELECT pg_catalog.current_database() AS database, session_user AS user,
      (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid()) AS ssl`;
  const mismatches = [
    row.database !== target.database && `database ${row.database}, expected ${target.database}`,
    row.user !== target.user && `user ${row.user}, expected ${target.user}`,
    target.tls !== "loopback" && row.ssl !== true && "an unencrypted session"
  ].filter(Boolean);
  if (mismatches.length > 0) throw new Error(`${SESSION}: the AuthFn migration session has ${mismatches.join("; ")}`);
}

/**
 * Refuses a database that holds a persistent AuthFn relation in any schema
 * other than `public` (such as a role-named schema `db:push` created it in),
 * system schemas included. The runtime
 * resolves AuthFn tables by unqualified name through its own role's
 * `search_path`, which this session cannot see, while `authfn:migrate`
 * migrates `public` alone; migrating would build and journal a second, empty
 * store while the runtime may still read the other one. The catalogs, types,
 * functions and operators are named in `pg_catalog`, so no schema on the
 * role's `search_path` can hide a table, whether or not the path is pinned;
 * the table names travel as one text parameter, so the check does not rely on
 * postgres.js's array types, which it reads through the role's operators.
 * Throws naming each such schema.
 */
export async function assertAuthfnTablesOnlyInPublic(sql: Sql): Promise<void> {
  const rows = await sql<{ schema: string }[]>`
    SELECT DISTINCT n.nspname AS schema FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
    WHERE c.relname::pg_catalog.text OPERATOR(pg_catalog.=) ANY(pg_catalog.string_to_array(${AUTHFN_TABLE_NAMES.join(",")}, ','))
      AND c.relkind OPERATOR(pg_catalog.=) ANY('{r,p,v,m,f}'::pg_catalog."char"[])
      AND c.relpersistence OPERATOR(pg_catalog.<>) 't' AND n.nspname OPERATOR(pg_catalog.<>) 'public'
    ORDER BY 1`;
  if (rows.length > 0) {
    const schemas = rows.map((row) => `"${row.schema}"`).join(", ");
    throw new Error(
      `${SCHEMA_CONFLICT}: AuthFn tables exist in schema ${schemas} outside public, and the runtime may still read them, ` +
        "but authfn:migrate migrates only public; move those tables to public (ALTER TABLE ... SET SCHEMA public) " +
        "so the runtime and the history share one store, then run it again"
    );
  }
}

/**
 * Prepares the one migration session: `lock_timeout` and `statement_timeout`
 * bound each wait and each statement, `search_path` is pinned to `public`
 * alone before any query reads the database (the history creates tables by
 * unqualified name, while its guards and foreign keys name `public`; with
 * `pg_catalog` unlisted, PostgreSQL searches it first), the session proves
 * its target (`assertAuthfnSessionTarget`), no AuthFn table exists outside
 * `public` (`assertAuthfnTablesOnlyInPublic`), and only then does it take the
 * advisory lock that serializes runs. A mismatch or conflict throws before
 * any lock or DDL. The namespace check runs again once the lock is held, so
 * an AuthFn table created outside `public` while the run waited still stops
 * it before any DDL; the caller ends the session, which releases the lock.
 */
export async function prepareAuthfnMigrationSession(sql: Sql, target: AuthfnMigrationTarget): Promise<void> {
  await sql.unsafe(`SET lock_timeout = '${AUTHFN_MIGRATION_LOCK_TIMEOUT}'`);
  await sql.unsafe(`SET statement_timeout = '${AUTHFN_MIGRATION_STATEMENT_TIMEOUT}'`);
  await sql.unsafe("SET search_path = public");
  await assertAuthfnSessionTarget(sql, target);
  await assertAuthfnTablesOnlyInPublic(sql);
  await sql`SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext(${AUTHFN_MIGRATION_LOCK_KEY}))`;
  await assertAuthfnTablesOnlyInPublic(sql);
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw invalid("DATABASE_URL has invalid percent-encoding in its user or password");
  }
}

function invalid(message: string): Error {
  return new Error(`${INVALID}: ${message}`);
}
