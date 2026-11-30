import type { Sql } from "postgres";
import { afterEach, describe, expect, it } from "vitest";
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
  await Promise.all(clients.splice(0).map((sql) => sql.end({ timeout: 0 })));
});

function open(env: Record<string, string>) {
  const sql = openAuthfnMigrationClient(authfnMigrationConnection(env), { max: 1 });
  clients.push(sql);
  return sql.options as unknown as { host: string[]; ssl: unknown; connection: Record<string, unknown> };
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
    const options = open({ DATABASE_URL: url });
    expect(options.host).toEqual(["db.example"]);
    expect(options.ssl).toBe("verify-full");
    expect(options.connection).not.toHaveProperty("sslrootcert");
  });

  it("allows a loopback database without TLS", () => {
    const options = open({ DATABASE_URL: "postgres://authfn@127.0.0.1:55432/account" });
    expect(options.host).toEqual(["127.0.0.1"]);
    expect(options.ssl).toBe(false);
  });

  it("pins the dev root CA for one host", () => {
    const options = open({
      DATABASE_URL: "postgres://authfn@db.example:6543/account?sslmode=require",
      AUTHFN_DEPLOY_ENVIRONMENT: "dev",
      AUTHFN_DEV_ROOT_CA_PEM: "test-root-ca-pem"
    });
    expect(options.host).toEqual(["db.example"]);
    expect(options.ssl).toMatchObject({ ca: "test-root-ca-pem" });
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
    ["an IPv6 literal postgres.js cannot parse", { DATABASE_URL: "postgres://authfn@[::1]:5432/account" }, /hostname and a numeric port/]
  ])("refuses %s before any client exists", (_name, env, message) => {
    expect(() => authfnMigrationConnection(env)).toThrow(message);
  });

  it("gives drizzle-kit the verify-full URL and keeps a loopback URL unchanged", () => {
    expect(authfnMigrationConnection({ DATABASE_URL: "postgres://authfn@db.example:6543/account?application_name=authfn&sslrootcert=system" }))
      .toEqual({ kind: "url", url: "postgres://authfn@db.example:6543/account?application_name=authfn&sslmode=verify-full" });
    expect(authfnMigrationConnection({ DATABASE_URL: "postgres://authfn@127.0.0.1:55432/account" }))
      .toEqual({ kind: "url", url: "postgres://authfn@127.0.0.1:55432/account" });
  });

  it("refuses a client whose parsed options would skip certificate verification", () => {
    expect(() =>
      openAuthfnMigrationClient({ kind: "url", url: "postgres://authfn@db.example/account?sslmode=require" }, { max: 1 })
    ).toThrow(/without certificate verification/);
  });
});
