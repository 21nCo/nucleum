import { postgresUrlTarget } from "@21n/file-processing/postgres-url";
import type { Sql } from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authfnMigrationConnection,
  openAuthfnMigrationClient
} from "../../../services/account/src/db/authfn-migration-client";

/**
 * The AuthFn migration connects with postgres.js, so `DATABASE_URL` must be
 * judged by what postgres.js does with it. Every client here is built against
 * an unreachable host and closed without a query: postgres.js connects
 * lazily, so these tests never open a connection.
 */
const clients: Sql[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(clients.splice(0).map((sql) => sql.end({ timeout: 0 })));
});

/** The defaults postgres.js would fill in from the environment, and a process-wide override of certificate checks. */
function stubHostileEnvironment() {
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  vi.stubEnv("PGHOST", "attacker.example");
  vi.stubEnv("PGPORT", "6666");
  vi.stubEnv("PGDATABASE", "other_database");
  vi.stubEnv("PGUSER", "other_user");
}

const pinnedEnv = { AUTHFN_DEPLOY_ENVIRONMENT: "dev", AUTHFN_DEV_ROOT_CA_PEM: "test-root-ca-pem" };

function open(env: Record<string, string>) {
  const sql = openAuthfnMigrationClient(authfnMigrationConnection(env), { max: 1 });
  clients.push(sql);
  return sql.options as unknown as {
    host: string[];
    port: number[];
    database: string;
    user: string;
    ssl: unknown;
    connection: Record<string, unknown>;
  };
}

describe("authfn:migrate connection", () => {
  it.each([
    ["sslmode=verify-full", "postgres://authfn@db.example/account?sslmode=verify-full"],
    ["sslrootcert=system", "postgres://authfn@db.example/account?sslrootcert=system"],
    ["sslrootcert=system with sslmode=require", "postgresql://authfn@db.example/account?sslmode=require&sslrootcert=system"],
    ["ssl=verify-full", "postgres://authfn@db.example/account?ssl=verify-full"]
  ])("connects with ssl verify-full and no sslrootcert startup parameter for %s", (_name, url) => {
    const connection = authfnMigrationConnection({ DATABASE_URL: url });
    expect(connection.kind === "url" && new URL(connection.url).searchParams.toString()).toBe("sslmode=verify-full");
    stubHostileEnvironment();
    const options = open({ DATABASE_URL: url });
    expect(options).toMatchObject({ host: ["db.example"], port: [5432], database: "account", user: "authfn" });
    expect(options.ssl).toEqual({ rejectUnauthorized: true });
    expect(options.connection).not.toHaveProperty("sslrootcert");
  });

  it.each([
    ["one host", "postgres://authfn@DB.Example/account?sslmode=verify-full", ["DB.Example"], [5432]],
    ["one host with a port", "postgres://authfn@db.example:6543/account?sslmode=verify-full", ["db.example"], [6543]],
    ["several hosts", "postgres://authfn@db1.example:5433,db2.example/account?sslmode=verify-full", ["db1.example", "db2.example"], [5433, 5432]],
    ["a loopback host", "postgresql://authfn@localhost/account", ["localhost"], [5432]]
  ])("hands postgres.js the hosts postgresUrlTarget reads, with explicit ports, for %s", (_name, url, hosts, ports) => {
    stubHostileEnvironment();
    const options = open({ DATABASE_URL: url });
    expect(options.host).toEqual(postgresUrlTarget(url).hosts);
    expect(options).toMatchObject({ host: hosts, port: ports, database: "account", user: "authfn" });
  });

  it("allows a loopback database without TLS", () => {
    const options = open({ DATABASE_URL: "postgres://authfn@127.0.0.1:55432/account" });
    expect(options.host).toEqual(["127.0.0.1"]);
    expect(options.ssl).toBe(false);
  });

  it("pins the dev root CA for one host and keeps certificate checks on", () => {
    stubHostileEnvironment();
    const options = open({ DATABASE_URL: "postgres://authfn@db.example:6543/account?sslmode=require", ...pinnedEnv });
    expect(options).toMatchObject({ host: ["db.example"], port: [6543], database: "account", user: "authfn" });
    expect(options.ssl).toMatchObject({ ca: "test-root-ca-pem", rejectUnauthorized: true });
  });

  it.each([
    ["a plaintext remote URL", { DATABASE_URL: "postgres://authfn@db.example/account" }, /remote DATABASE_URL must use/],
    ["sslmode=require without verification", { DATABASE_URL: "postgres://authfn@db.example/account?sslmode=require" }, /remote DATABASE_URL must use/],
    [
      "uppercase SYSTEM with sslmode=require",
      { DATABASE_URL: "postgres://authfn@db.example/account?sslrootcert=SYSTEM&sslmode=require" },
      /sslrootcert only as the exact lowercase value system/
    ],
    [
      "a userinfo that hides a remote host behind a loopback one",
      { DATABASE_URL: "postgres://a@db.example,b@localhost/account" },
      /hostname and a numeric port/
    ],
    ["a remote host listed next to a loopback one", { DATABASE_URL: "postgres://authfn@db.example,localhost/account" }, /remote DATABASE_URL must use/],
    ["a repeated TLS parameter", { DATABASE_URL: "postgres://authfn@db.example/account?sslmode=verify-full&sslmode=disable" }, /must not repeat TLS parameters/],
    [
      "an https URL on a dev deploy with a pinned CA",
      { DATABASE_URL: "https://authfn@db.example/account", AUTHFN_DEPLOY_ENVIRONMENT: "dev", AUTHFN_DEV_ROOT_CA_PEM: "test-root-ca-pem" },
      /must use the postgres protocol/
    ],
    [
      "several hosts on a dev deploy with a pinned CA",
      { DATABASE_URL: "postgres://authfn@db.example,localhost/account", AUTHFN_DEPLOY_ENVIRONMENT: "dev", AUTHFN_DEV_ROOT_CA_PEM: "test-root-ca-pem" },
      /must name exactly one host/
    ],
    ["a missing URL", { DATABASE_URL: " " }, /DATABASE_URL is required/],
    ["a URL without an authority", { DATABASE_URL: "postgres:broken?sslmode=verify-full" }, /hostname and a numeric port/],
    ["an empty host", { DATABASE_URL: "postgres:///account?sslmode=verify-full" }, /hostname and a numeric port/],
    ["an empty host after a comma", { DATABASE_URL: "postgres://authfn@db.example,/account?sslmode=verify-full" }, /hostname and a numeric port/],
    [
      "a non-numeric port on a later host",
      { DATABASE_URL: "postgres://authfn@db1.example:5432,db2.example:oops/account?sslmode=verify-full" },
      /hostname and a numeric port/
    ],
    ["an IPv6 literal postgres.js cannot parse", { DATABASE_URL: "postgres://authfn@[::1]:5432/account" }, /hostname and a numeric port/],
    ["an empty database path", { DATABASE_URL: "postgres://authfn@db.example/?sslmode=verify-full" }, /must name a user and a database/],
    ["no database path", { DATABASE_URL: "postgres://authfn@db.example?sslmode=verify-full" }, /must name a user and a database/],
    ["an empty database on a dev deploy with a pinned CA", { DATABASE_URL: "postgres://authfn@db.example:6543/", ...pinnedEnv }, /must name a user and a database/],
    ["no user", { DATABASE_URL: "postgres://db.example/account?sslmode=verify-full" }, /must name a user and a database/],
    ["a verifying URL with an IP address", { DATABASE_URL: "postgres://authfn@203.0.113.10/account?sslmode=verify-full" }, /by DNS name, not IP address/],
    [
      "a verifying URL with an IP address among its hosts",
      { DATABASE_URL: "postgres://authfn@db.example,203.0.113.10/account?sslrootcert=system" },
      /by DNS name, not IP address/
    ]
  ])("refuses %s before any client exists", (_name, env, message) => {
    expect(() => authfnMigrationConnection(env)).toThrow(message);
  });

  it("gives drizzle-kit the verify-full URL and keeps a loopback URL unchanged", () => {
    expect(authfnMigrationConnection({ DATABASE_URL: "postgres://authfn@db.example:6543/account?application_name=authfn&sslrootcert=system" }))
      .toMatchObject({ kind: "url", tls: "verify-full", url: "postgres://authfn@db.example:6543/account?application_name=authfn&sslmode=verify-full" });
    expect(authfnMigrationConnection({ DATABASE_URL: "postgres://authfn@127.0.0.1:55432/account" }))
      .toMatchObject({ kind: "url", tls: "loopback", url: "postgres://authfn@127.0.0.1:55432/account" });
  });

  const target = { hosts: ["db.example"], ports: [5432], database: "account", user: "authfn" };

  it.each([
    ["a remote loopback-kind URL with sslmode=require", { kind: "url", tls: "loopback", url: "postgres://authfn@db.example/account?sslmode=require", target }],
    ["a target other than the URL's", { kind: "url", tls: "loopback", url: "postgres://authfn@localhost/account", target }],
    ["a verifying connection to an IP address", { kind: "url", tls: "verify-full", url: "postgres://authfn@203.0.113.10/account?sslmode=verify-full", target: { ...target, hosts: ["203.0.113.10"] } }]
  ] as const)("refuses a client whose parsed options fail the check: %s", (_name, connection) => {
    expect(() => openAuthfnMigrationClient(connection, { max: 1 })).toThrow(/without certificate verification, to another target/);
  });
});
