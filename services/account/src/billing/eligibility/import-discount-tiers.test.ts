import { readFileSync } from "node:fs";
import type { Adapter } from "@superfunctions/db";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_PURGE_SETTLE_MS } from "../../datafn/account-purges.js";
import { DISCOUNT_TIER_MODEL } from "./discount-tiers.schema.js";
import { importDiscountTiers, parseLegacyTierExport } from "./import-discount-tiers.js";

const fixture = readFileSync(new URL("./fixtures/legacy-tier-export.json", import.meta.url), "utf8");
const trial = (discount: unknown, extra: object = {}) => ({ plan: "trial", discount, ...extra });
const parseOne = (userPlan: unknown, transactions: unknown = []) =>
  parseLegacyTierExport(JSON.stringify([{ actorId: "test-user", userPlan, transactions }])).accounts[0].tier;
const fixtureUsers = (JSON.parse(fixture) as { actorId?: string }[])
  .flatMap(({ actorId }) => actorId && actorId !== "test-not-a-user" ? [actorId] : []);

async function createStore() {
  const database = memoryAdapter({ debug: false });
  for (const id of fixtureUsers) await database.create({ model: "users", data: { id } });
  const rows = async () => {
    const stored = await database.findMany<{ userId: string; tier: number }>({ model: DISCOUNT_TIER_MODEL, where: [] });
    return Object.fromEntries(stored.map(({ userId, tier }) => [userId, tier]));
  };
  return { database, rows };
}

describe("legacy discount tier import", () => {
  it("loads the tiers of a legacy export, and a second run changes nothing", async () => {
    const { database, rows } = await createStore();
    const counts = {
      accounts: 10,
      unmapped: 2,
      withoutDiscount: { noTier: 1, unknownTier: 1, paid: 3, unsettled: 1, unreadable: 1 },
      updated: 0,
      removed: 0
    };
    const tiers = { "test-early-adopter": 50, "test-early-user": 35 };

    expect(await importDiscountTiers(database, parseLegacyTierExport(fixture)))
      .toEqual({ ...counts, inserted: 2, unchanged: 0 });
    expect(await rows()).toEqual(tiers);

    expect(await importDiscountTiers(database, parseLegacyTierExport(fixture)))
      .toEqual({ ...counts, inserted: 0, unchanged: 2 });
    expect(await rows()).toEqual(tiers);
  });

  it("follows a corrected export for the accounts it lists and keeps the others", async () => {
    const { database, rows } = await createStore();
    await importDiscountTiers(database, parseLegacyTierExport(fixture));
    const corrected = JSON.stringify([
      { actorId: "test-early-adopter", userPlan: trial({ first: 50 }), transactions: [{ status: "completed" }] },
      { actorId: "test-no-discount", userPlan: trial({ first: 35 }), transactions: [] }
    ]);
    expect(await importDiscountTiers(database, parseLegacyTierExport(corrected)))
      .toMatchObject({ inserted: 1, removed: 1, unchanged: 0, withoutDiscount: { paid: 1 } });
    expect(await rows()).toEqual({ "test-early-user": 35, "test-no-discount": 35 });

    const upgraded = JSON.stringify([{ actorId: "test-early-user", userPlan: trial({ first: 50 }), transactions: [] }]);
    expect(await importDiscountTiers(database, parseLegacyTierExport(upgraded))).toMatchObject({ updated: 1 });
    expect(await rows()).toEqual({ "test-early-user": 50, "test-no-discount": 35 });

    await database.delete({ model: "users", where: [{ field: "id", operator: "eq", value: "test-early-user" }] });
    expect(await importDiscountTiers(database, parseLegacyTierExport(upgraded)))
      .toMatchObject({ unmapped: 1, removed: 1, updated: 0, unchanged: 0 });
    expect(await rows()).toEqual({ "test-no-discount": 35 });
  });

  it("fails an import that a purge of a deleted account may not wait for", async () => {
    const { database } = await createStore();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const takes = (minutes: number): Adapter => ({
        ...database,
        transaction: (callback) => database.transaction((trx) => callback({
          ...trx,
          findMany: async (params) => {
            if (params.model === "users") vi.setSystemTime(Date.now() + minutes * 60_000);
            return trx.findMany(params);
          }
        }))
      });
      await expect(importDiscountTiers(takes(9), parseLegacyTierExport(fixture))).resolves.toMatchObject({ inserted: 2 });
      await expect(importDiscountTiers(takes(11), parseLegacyTierExport(fixture)))
        .rejects.toMatchObject({ code: "IMPORT_TIMED_OUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("has PostgreSQL end an import that stalls before its commit, within the settle time of a purge", async () => {
    const { database } = await createStore();
    const steps: string[] = [];
    await importDiscountTiers({
      ...database,
      transaction: (callback) => database.transaction((trx) => callback({
        ...trx,
        findMany: async (params) => {
          steps.push(`read ${params.model}`);
          return trx.findMany(params);
        },
        rawSql: {
          dialect: "postgres",
          query: async () => [],
          execute: async (statement) => { steps.push(statement); }
        }
      }))
    }, parseLegacyTierExport(fixture));

    expect(steps.slice(1)).toEqual([`read ${DISCOUNT_TIER_MODEL}`, "read users"]);
    const [, commitWait] = /^SET LOCAL idle_in_transaction_session_timeout = (\d+)$/.exec(steps[0]) ?? [];
    expect(Number(commitWait)).toBeGreaterThan(0);
    expect(10 * 60_000 + Number(commitWait)).toBeLessThan(ACCOUNT_PURGE_SETTLE_MS);
  });

  it.each([
    { name: "a failed transaction", transactions: [{ status: "failed" }, { status: "failed", provider: "self" }], tier: 50 },
    { name: "a completed one after a failed one", transactions: [{ status: "failed" }, { status: "completed" }], tier: "paid" },
    { name: "a pending transaction", transactions: [{ status: "pending" }], tier: "unsettled" },
    { name: "a failed App Store transaction", transactions: [{ status: "failed", provider: "apple" }], tier: "unsettled" },
    { name: "a transaction in an unknown state", transactions: [{ status: "test-unknown" }], tier: "unsettled" },
    { name: "a transaction without a state", transactions: [{}], tier: "unsettled" },
    { name: "an unreadable transaction", transactions: [null], tier: "unsettled" },
    { name: "no transaction list", transactions: null, tier: "unreadable" }
  ])("answers $tier for a trial with $name", ({ transactions, tier }) => {
    expect(parseOne(trial({ first: 50 }), transactions)).toBe(tier);
  });

  it.each([
    { name: "a transaction", userPlan: trial({ first: 50 }, { transactionId: "transaction:test" }), tier: "paid" },
    { name: "a payment date", userPlan: trial({ first: 50 }, { paymentDate: "2026-03-01" }), tier: "paid" },
    { name: "a payment status", userPlan: trial({ first: 50 }, { status: "cancelled" }), tier: "paid" },
    { name: "a plan that is not a trial", userPlan: { plan: "sync", discount: { first: 50 } }, tier: "paid" },
    { name: "an unknown plan", userPlan: { plan: "test-plan", discount: { first: 50 } }, tier: "paid" },
    { name: "no plan record", userPlan: null, tier: "unreadable" },
    { name: "a plan that is not text", userPlan: { plan: 1, discount: { first: 50 } }, tier: "unreadable" },
    { name: "a tier Nucleum does not sell", userPlan: trial({ first: 100 }), tier: "unknownTier" },
    { name: "a tier written as text", userPlan: trial({ first: "50" }), tier: "unknownTier" },
    { name: "a discount without its record", userPlan: trial(50), tier: "unknownTier" },
    { name: "a zero discount", userPlan: trial({ first: 0 }), tier: "noTier" },
    { name: "an empty discount", userPlan: trial({}), tier: "noTier" }
  ])("gives no discount to an account with $name", ({ userPlan, tier }) => {
    expect(parseOne(userPlan)).toBe(tier);
  });

  it.each([{}, { actorId: null }, { actorId: "" }, { actorId: " test-user" }, { userId: "user:test" }])(
    "refuses and counts a row without a mapped user: %j",
    (row) => {
      expect(parseLegacyTierExport(JSON.stringify([{ ...row, userPlan: trial({ first: 50 }) }])))
        .toEqual({ accounts: [], unmapped: 1 });
    }
  );

  it.each([
    { name: "is not JSON", json: '[{"actorId": test-user', message: /^The legacy tier export is not valid JSON$/ },
    { name: "is not a list", json: "{}", message: /must be a JSON array/ },
    { name: "has a row that is not an object", json: "[null]", message: /Row 0 .* not an object/ },
    { name: "repeats an account", json: '[{"actorId":"test-a"},{"actorId":"test-a"}]', message: /Row 1 .* repeats/ }
  ])("fails an export that $name", ({ json, message }) => {
    expect(() => parseLegacyTierExport(json)).toThrow(message);
  });
});
