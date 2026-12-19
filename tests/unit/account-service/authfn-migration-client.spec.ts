import postgres, { type Sql } from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTHFN_MIGRATION_APPLICATION_NAME,
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl,
  type AuthfnMigrationTarget
} from "../../../services/account/src/db/authfn-migration-client";

/** Every argument list postgres() received, so a test can show the AuthFn client never hands it a URL string. */
const postgresCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("postgres", async (importOriginal) => {
  const actual = await importOriginal<{ default: (...args: unknown[]) => unknown }>();
  return {
    ...actual,
    default: (...args: unknown[]) => {
      postgresCalls.push(args);
      return actual.default(...args);
    }
  };
});

/**
 * `authfn:migrate` reads `DATABASE_URL` once (parseAuthfnDatabaseUrl) and
 * builds its postgres.js client from that parse alone. Every client here is
 * built against an unreachable host and closed without a query: postgres.js
 * connects lazily, so these tests never open a connection.
 */
const clients: Sql[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  postgresCalls.length = 0;
  await Promise.all(clients.splice(0).map((sql) => sql.end({ timeout: 0 })));
});

/** A visibly fake password-like value, built at runtime so no committed literal assigns a password. */
const fakePassword = (...parts: string[]) => ["test", ...parts, "password"].join("-");
/** A visibly fake query key that names a password, built at runtime. */
const fakeKey = (separator = "-") => ["test", "password", "value"].join(separator);

/** The defaults postgres.js would otherwise fill in from the environment, and a process-wide override of certificate checks. */
function stubHostileEnvironment() {
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  vi.stubEnv("PGHOST", "attacker.example");
  vi.stubEnv("PGPORT", "6666");
  vi.stubEnv("PGDATABASE", "other_database");
  vi.stubEnv("PGUSER", "other_user");
  vi.stubEnv("PGPASSWORD", fakePassword("other"));
  vi.stubEnv("PGAPPNAME", "other_app");
  vi.stubEnv("PGTARGETSESSIONATTRS", "read-only");
  vi.stubEnv("PGSSL", "false");
}

const pinnedEnv = { AUTHFN_DEPLOY_ENVIRONMENT: "dev", AUTHFN_DEV_ROOT_CA_PEM: "test-root-ca-pem" };

/** The postgres.js options these tests read. */
interface ParsedOptions {
  host: string[];
  port: number[];
  database: string;
  user: string;
  pass: unknown;
  ssl: unknown;
  target_session_attrs: unknown;
  connection: Record<string, unknown>;
}

/** The fields postgres.js writes into its StartupMessage (connection.js: Object.assign({ user, database }, options.connection)). */
function startupFields(options: ParsedOptions): Record<string, unknown> {
  return Object.assign({ user: options.user, database: options.database }, options.connection);
}

/** postgres.js's own reading of `url`, with every PG* fallback cleared so only the URL counts. */
function postgresJsOwnParse(url: string) {
  for (const name of Object.keys(process.env).filter((key) => key.startsWith("PG"))) vi.stubEnv(name, "");
  const sql = postgres(url, { max: 1 });
  clients.push(sql);
  return sql.options as unknown as ParsedOptions;
}

/**
 * Opens a migration client for `target` and returns postgres.js's parsed
 * options. `session` may carry keys outside AuthfnSessionOptions on purpose
 * (see "ignores session settings").
 */
function open(target: AuthfnMigrationTarget, session: object = { max: 1 }) {
  const sql = openAuthfnMigrationClient(target, session as never);
  clients.push(sql);
  return sql.options as unknown as ParsedOptions;
}

const url = (value: string) => ({ DATABASE_URL: value });

/**
 * A URL whose userinfo carries a password, built at runtime from visibly fake
 * parts so no committed literal looks like a credential-bearing URL.
 */
const withPassword = (user: string, password: string, rest: string) => "postgres://" + [user, password].join(":") + "@" + rest;

describe("authfn:migrate DATABASE_URL", () => {
  it.each([
    ["sslmode=verify-full", "postgres://authfn@db.example/account?sslmode=verify-full", "db.example", 5432],
    ["sslrootcert=system", "postgres://authfn@db.example/account?sslrootcert=system", "db.example", 5432],
    ["sslrootcert=system with sslmode=require", "postgresql://authfn@db.example/account?sslmode=require&sslrootcert=system", "db.example", 5432],
    ["ssl=verify-full", "postgres://authfn@db.example/account?ssl=verify-full", "db.example", 5432],
    ["a port and a password", withPassword("authfn", fakePassword(), "db.example:6543/account?sslmode=verify-full"), "db.example", 6543],
    ["a mixed-case host", "postgres://authfn@DB.Example/account?sslmode=verify-full", "DB.Example", 5432],
    ["a percent-encoded user and a dotted database", "postgres://authfn%2Dmigrate@db.example/account.v3_db-1?sslmode=verify-full", "db.example", 5432]
  ])("verifies the certificate for %s", (_name, value, host, port) => {
    const target = parseAuthfnDatabaseUrl(url(value));
    expect(target).toMatchObject({ host, port, tls: "verify-full" });
    expect(target.ca).toBeUndefined();
  });

  it.each([
    ["localhost", "postgresql://authfn@localhost/account", "localhost", 5432],
    ["127.0.0.1 with a port", "postgres://authfn@127.0.0.1:55432/account", "127.0.0.1", 55432]
  ])("allows %s without TLS", (_name, value, host, port) => {
    expect(parseAuthfnDatabaseUrl(url(value))).toMatchObject({ host, port, tls: "loopback" });
  });

  it("pins the dev root CA on a dev deploy", () => {
    expect(parseAuthfnDatabaseUrl({ ...url("postgres://authfn@db.example:6543/account?sslmode=require"), ...pinnedEnv })).toEqual({
      host: "db.example",
      port: 6543,
      user: "authfn",
      password: "",
      database: "account",
      tls: "pinned",
      ca: "test-root-ca-pem"
    });
  });

  it.each([
    ["a missing URL", " "],
    ["a NUL in application_name", "postgres://authfn@db.example/account?sslmode=verify-full&application_name=x%00database%00other"],
    ["a NUL in application_name on loopback", "postgres://authfn@localhost/account?application_name=x%00database%00other"],
    ["a NUL in the user", "postgres://authfn%00database%00other@db.example/account?sslmode=verify-full"],
    ["a newline in the user", "postgres://authfn%0Aother@db.example/account?sslmode=verify-full"],
    ["a NUL in the password", withPassword("authfn", ["test", "password"].join("%00"), "db.example/account?sslmode=verify-full")],
    ["a raw control character", "postgres://authfn@db.example/acc\u0000ount?sslmode=verify-full"],
    ["a fragment carrying query keys", "postgres://authfn@db.example/account?sslmode=verify-full#&connect_timeout=1&application_name=y"],
    ["a bare fragment", "postgres://authfn@db.example/account?sslmode=verify-full#x"],
    ["application_name", "postgres://authfn@db.example/account?sslmode=verify-full&application_name=x"],
    ["a database query parameter", "postgres://authfn@db.example/account?sslmode=verify-full&database=other"],
    ["a user query parameter", "postgres://authfn@db.example/account?sslmode=verify-full&user=other_user"],
    ["database and user on loopback", "postgres://authfn@localhost/account?database=other&user=other_user"],
    ["options", "postgres://authfn@db.example/account?sslmode=verify-full&options=-csearch_path%3Dx"],
    ["a client option", "postgres://authfn@db.example/account?sslmode=verify-full&target_session_attrs=read-only"],
    ["a database query parameter on a dev deploy", "postgres://authfn@db.example/account?sslmode=require&database=other", pinnedEnv],
    ["a percent-encoded database", "postgres://authfn@db.example/account%2Ddb?sslmode=verify-full"],
    ["a percent-encoded database on a dev deploy", "postgres://authfn@db.example/account%2Ddb?sslmode=require", pinnedEnv],
    ["a database path with a slash", "postgres://authfn@db.example/account/other?sslmode=verify-full"],
    ["an empty database", "postgres://authfn@db.example/?sslmode=verify-full"],
    ["no database path", "postgres://authfn@db.example?sslmode=verify-full"],
    ["an empty database on a dev deploy", "postgres://authfn@db.example:6543/", pinnedEnv],
    ["a database of one dot", "postgres://authfn@db.example/.?sslmode=verify-full"],
    ["a database of two dots", "postgres://authfn@db.example/..?sslmode=verify-full"],
    ["a database of one dot on loopback", "postgres://authfn@localhost/."],
    ["a database of two dots on loopback", "postgres://authfn@127.0.0.1:55432/.."],
    ["a database of one dot on a dev deploy", "postgres://authfn@db.example:6543/.?sslmode=require", pinnedEnv],
    ["a database of two dots on a dev deploy", "postgres://authfn@db.example:6543/..?sslmode=require", pinnedEnv],
    ["a user made only of dots", "postgres://..@db.example/account?sslmode=verify-full"],
    ["a user made only of dots on loopback", "postgres://.@localhost/account"],
    ["no user", "postgres://db.example/account?sslmode=verify-full"],
    ["an empty user", withPassword("", fakePassword(), "db.example/account?sslmode=verify-full")],
    ["malformed percent-encoding in the user", "postgres://authfn%zz@db.example/account?sslmode=verify-full"],
    ["two hosts", "postgres://authfn@db1.example,db2.example/account?sslmode=verify-full"],
    ["two hosts with ports", "postgres://authfn@db1.example:5433,db2.example:5432/account?sslmode=verify-full"],
    ["a remote host listed next to a loopback one", "postgres://authfn@db.example,localhost/account"],
    ["a userinfo that hides a remote host behind a loopback one", "postgres://a@db.example,b@localhost/account"],
    ["two hosts on a dev deploy", "postgres://authfn@db.example,localhost/account", pinnedEnv],
    ["a URL without an authority", "postgres:broken?sslmode=verify-full"],
    ["an empty host", "postgres://authfn@/account?sslmode=verify-full"],
    ["no host at all", "postgres:///account?sslmode=verify-full"],
    ["a non-numeric port", "postgres://authfn@db.example:oops/account?sslmode=verify-full"],
    ["port 0", "postgres://authfn@db.example:0/account?sslmode=verify-full"],
    ["a port above 65535", "postgres://authfn@db.example:70000/account?sslmode=verify-full"],
    ["an IPv6 literal", "postgres://authfn@[::1]:5432/account"],
    ["a percent-encoded host", "postgres://authfn@db%2Eexample/account?sslmode=verify-full"],
    ["a verifying URL with a numeric host the resolver reads as an IP address", "postgres://authfn@1234/account?sslmode=verify-full"],
    ["an https URL on a dev deploy", "https://authfn@db.example/account", pinnedEnv],
    ["a plaintext remote URL", "postgres://authfn@db.example/account"],
    ["sslmode=require without verification", "postgres://authfn@db.example/account?sslmode=require"],
    ["uppercase SYSTEM with sslmode=require", "postgres://authfn@db.example/account?sslrootcert=SYSTEM&sslmode=require"],
    ["an sslrootcert file", "postgres://authfn@db.example/account?sslrootcert=/etc/ca.pem&sslmode=verify-full"],
    ["a repeated TLS parameter", "postgres://authfn@db.example/account?sslmode=verify-full&sslmode=disable"],
    ["a verifying URL with an IP address", "postgres://authfn@203.0.113.10/account?sslmode=verify-full"],
    ["a loopback URL with sslmode=require", "postgres://authfn@localhost/account?sslmode=require"],
    ["a doubled ? before sslmode=require on loopback", "postgres://authfn@localhost/account??sslmode=require"],
    ["a doubled ? before sslrootcert on loopback", "postgres://authfn@localhost/account??sslrootcert=not-system"],
    ["a doubled ? before sslmode=verify-full on a remote host", "postgres://authfn@db.example/account??sslmode=verify-full"]
  ] as [string, string, Record<string, string>?][])("refuses %s before any client exists", (_name, value, extra = {}) => {
    expect(() => parseAuthfnDatabaseUrl({ ...url(value), ...extra })).toThrow(/^AUTHFN_MIGRATION_DATABASE_URL_INVALID: /);
  });

  it.each([
    ["a bare unsupported key", `postgres://authfn@db.example/account?sslmode=verify-full&${fakeKey()}`],
    ["an unsupported key with a value", `postgres://authfn@db.example/account?sslmode=verify-full&${fakeKey()}=${["test", "secret", "value"].join("-")}`],
    ["a percent-encoded unsupported key", `postgres://authfn@db.example/account?sslmode=verify-full&${fakeKey("%2D")}`],
    ["an unsupported key on loopback", `postgres://authfn@localhost/account?${fakeKey()}`],
    ["an unsupported key after a doubled ?", `postgres://authfn@localhost/account??${fakeKey()}`],
    ["an unsupported key on a dev deploy", `postgres://authfn@db.example/account?sslmode=require&${fakeKey()}`, pinnedEnv]
  ] as [string, string, Record<string, string>?][])("names %s by count only, never by its URL content", (_name, value, extra = {}) => {
    let message = "";
    try {
      parseAuthfnDatabaseUrl({ ...url(value), ...extra });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^AUTHFN_MIGRATION_DATABASE_URL_INVALID: DATABASE_URL has \d+ unsupported query parameter/);
    expect(message).not.toMatch(/test|password|secret|value/i);
  });
});

describe("authfn:migrate client", () => {
  const accepted: [string, string, Record<string, string>?][] = [
    ["sslmode=verify-full", "postgres://authfn@db.example/account?sslmode=verify-full"],
    ["sslrootcert=system", "postgres://authfn@db.example/account?sslrootcert=system"],
    ["sslrootcert=system with sslmode=require", "postgresql://authfn@db.example/account?sslmode=require&sslrootcert=system"],
    ["ssl=verify-full", "postgres://authfn@db.example/account?ssl=verify-full"],
    ["a port and a password", withPassword("authfn", fakePassword(), "db.example:6543/account?sslmode=verify-full")],
    ["a percent-encoded user", "postgres://authfn%2Dmigrate@db.example/account.v3_db-1?sslmode=verify-full"],
    ["a mixed-case host", "postgres://authfn@DB.Example/account?sslmode=verify-full"],
    ["localhost", "postgresql://authfn@localhost/account"],
    ["127.0.0.1 with a port", "postgres://authfn@127.0.0.1:55432/account"],
    ["a dev deploy with a pinned CA", "postgres://authfn@db.example:6543/account?sslmode=require", pinnedEnv]
  ];

  it.each(accepted)("builds %s from the parse alone, whatever PG* and NODE_TLS_REJECT_UNAUTHORIZED say", (_name, value, extra = {}) => {
    const target = parseAuthfnDatabaseUrl({ ...url(value), ...extra });
    stubHostileEnvironment();
    const options = open(target);
    expect(postgresCalls).toHaveLength(1);
    expect(postgresCalls[0]).toHaveLength(1);
    expect(typeof postgresCalls[0][0]).toBe("object");
    expect(options).toMatchObject({ host: [target.host], port: [target.port], user: target.user, database: target.database });
    expect(typeof options.pass === "function" && options.pass()).toBe(target.password);
    expect(options.target_session_attrs).toBe("read-write");
    expect(options.connection).toEqual({ application_name: AUTHFN_MIGRATION_APPLICATION_NAME });
    if (target.tls === "loopback") {
      expect(options.ssl).toBe(false);
    } else if (target.tls === "pinned") {
      expect(options.ssl).toMatchObject({ ca: "test-root-ca-pem", rejectUnauthorized: true });
    } else {
      expect(options.ssl).toEqual({ rejectUnauthorized: true });
    }
  });

  it.each(accepted)("sends only the parsed user and database, free of control characters, at startup for %s", (_name, value, extra = {}) => {
    const target = parseAuthfnDatabaseUrl({ ...url(value), ...extra });
    stubHostileEnvironment();
    const startup = startupFields(open(target));
    expect(startup).toEqual({ user: target.user, database: target.database, application_name: AUTHFN_MIGRATION_APPLICATION_NAME });
    expect(Object.entries(startup).flat().every((field) => typeof field === "string" && !/[\u0000-\u001f\u007f]/.test(field))).toBe(true);
  });

  it.each(accepted)("targets what postgres.js itself reads from the same URL for %s", (_name, value, extra = {}) => {
    const target = parseAuthfnDatabaseUrl({ ...url(value), ...extra });
    const own = postgresJsOwnParse(value);
    expect({ host: own.host, port: own.port, user: own.user, database: own.database })
      .toEqual({ host: [target.host], port: [target.port], user: target.user, database: target.database });
    expect(typeof own.pass === "function" ? own.pass() : own.pass).toBe(target.password);
  });

  it("ignores session settings that would replace the target", () => {
    const target = parseAuthfnDatabaseUrl(url("postgres://authfn@db.example/account?sslmode=verify-full"));
    const options = open(target, {
      max: 1,
      hostname: "attacker.example",
      pass: fakePassword("other"),
      db: "other_database",
      username: "other_user",
      path: "/tmp/.s.PGSQL.5432",
      ssl: false,
      connection: { database: "other_database" }
    });
    expect(options).toMatchObject({ host: ["db.example"], user: "authfn", database: "account", ssl: { rejectUnauthorized: true } });
    expect(typeof options.pass === "function" && options.pass()).toBe("");
    expect((options as unknown as { path: unknown }).path).toBeFalsy();
    expect(options.connection).toEqual({ application_name: AUTHFN_MIGRATION_APPLICATION_NAME });
  });

  const base: AuthfnMigrationTarget = { host: "db.example", port: 5432, user: "authfn", password: "", database: "account", tls: "verify-full" };

  it.each([
    ["an empty user, which postgres.js would take from PGUSER", { ...base, user: "" }],
    ["an empty database, which postgres.js would take from PGDATABASE", { ...base, database: "" }],
    ["port 0, which postgres.js would take from PGPORT", { ...base, port: 0 }],
    ["an empty host, which postgres.js would take from PGHOST", { ...base, host: "" }]
  ])("refuses a hand-built target postgres.js would complete from the environment: %s", (_name, target) => {
    stubHostileEnvironment();
    expect(() => openAuthfnMigrationClient(target, { max: 1 })).toThrow(/postgres.js would connect to the AuthFn database differently/);
  });
});
