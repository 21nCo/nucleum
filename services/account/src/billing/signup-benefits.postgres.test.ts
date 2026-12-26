import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Adapter } from "@superfunctions/db";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createCloudflareDatabase } from "../db/cloudflare.js";
import { createNodeDatabase } from "../db/node.js";
import { startDisposablePostgres, type DisposablePostgres } from "../testing/disposable-postgres.js";
import { createAccountTestHarness } from "../testing/harness.js";
import { createAccountBillFn } from "./server.js";
import { createSignupBenefits } from "./signup-benefits.js";

const CONNECTIONS = 4;
const harness = createAccountTestHarness();
const { logger } = harness.services.infra;
let postgres: DisposablePostgres;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(async () => {
  try {
    await harness.services.close();
  } finally {
    postgres?.stop();
  }
});

/** Holds callers until release and records how many had arrived when it opened. */
function createBarrier(count: number) {
  let open = (_arrivals: number) => {};
  const opened = new Promise<number>((resolve) => { open = resolve; });
  let arrived = 0;
  const release = () => open(arrived);
  const arrive = async () => {
    arrived += 1;
    if (arrived === count) release();
    await opened;
  };
  return { arrive, release, opened };
}

/** The signup benefits over one database, whose discount write waits at `beforeDiscount`. */
function signupBenefitsOver(database: Adapter, beforeDiscount: () => Promise<void>) {
  const billing = createAccountBillFn({
    auth: harness.services.auth, database, regionId: "test-region", env: {}, logger
  });
  return createSignupBenefits({
    getBillFn: async () => billing,
    database: {
      ...database,
      upsert: async (params) => {
        await beforeDiscount();
        return database.upsert(params);
      }
    },
    logger
  });
}

it.each([
  { name: "node", open: (url: string) => createNodeDatabase(url) },
  { name: "worker", open: (url: string) => createCloudflareDatabase({ ACCOUNT_DB: { connectionString: url } }) }
])("leaves one trial and one discount after simultaneous calls through the $name database", async ({ name, open }) => {
  const databaseName = `signup_benefits_${name}`;
  postgres.sql("postgres", `CREATE DATABASE ${databaseName}`);
  for (const { sql } of readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../drizzle/billfn", import.meta.url))
  })) {
    postgres.sql(databaseName, sql.join("\n"));
  }
  postgres.sql(databaseName, "INSERT INTO billing_discount_tiers (user_id, tier) VALUES ('test-early-adopter', 50)");
  const users = ["test-early-adopter", "test-user-1", "test-user-2", "test-user-3"];
  const logError = vi.spyOn(logger, "error");
  const databases = Array.from({ length: CONNECTIONS }, () => open(postgres.url(databaseName)));
  try {
    const expectedArrivals = users.length * CONNECTIONS;
    const { arrive, release, opened } = createBarrier(expectedArrivals);
    const grants = databases.map(({ adapter }) => signupBenefitsOver(adapter, arrive));
    await Promise.all(users.flatMap((userId) => grants.map((grant) => grant(userId).finally(release))));

    expect(logError.mock.calls).toEqual([]);
    expect(await opened).toBe(expectedArrivals);
    expect(postgres.sql(databaseName, "SELECT user_id || ' ' || tier FROM billing_discount_tiers ORDER BY user_id"))
      .toBe("test-early-adopter 50\ntest-user-1 35\ntest-user-2 35\ntest-user-3 35");
    expect(postgres.sql(
      databaseName,
      `SELECT "billingAccountId" || ' ' || kind FROM billfn_entitlement_grants ORDER BY "billingAccountId"`
    )).toBe(users.map((userId) => `ba_user_${userId} trial`).join("\n"));
  } finally {
    logError.mockRestore();
    await Promise.all(databases.map((database) => database.close()));
  }
}, 60_000);
