import fs from "node:fs";
import { BillingCycle, PlanType } from "@nucleum/schema/account/subscription";
import { Product } from "@nucleum/schema/product.type";
import { describe, expect, it } from "vitest";
import { paymentProductsList } from "../../../server/common/plan/paymentProducts";
import {
  BILLING_PLAN_IDENTITIES,
  createBillingCatalog
} from "../../../services/account/src/billing/catalog/catalog";

const intervals = {
  [BillingCycle.MONTHLY]: "month",
  [BillingCycle.YEARLY]: "year",
  [BillingCycle.LIFETIME]: "lifetime"
};

const byText = (left: string, right: string) => left.localeCompare(right);

function catalogRows(environment: "test_mode" | "live_mode"): string[] {
  return createBillingCatalog(environment).plans.flatMap((plan) =>
    plan.prices.map(({ interval, eligibility, providerProductId }) =>
      [plan.metadata?.planType, plan.metadata?.product, interval, eligibility ?? "untagged", providerProductId].join("|")
    )
  ).sort(byText);
}

function legacyRows(key: "dodoTestProductId" | "dodoProductId"): string[] {
  return paymentProductsList.map((entry) =>
    [
      entry.plan,
      entry.product ?? Product.NUCLEUM,
      intervals[entry.cycle],
      entry.discount ? `tier-${entry.discount}` : "untagged",
      entry[key]
    ].join("|")
  ).sort(byText);
}

describe("billing catalog", () => {
  it("maps every plan key to its own plan type and product", () => {
    expect(BILLING_PLAN_IDENTITIES).toEqual({
      "memotron-sync": { planType: PlanType.CLOUD_SYNC, product: Product.MEMOTRON },
      "pointron-sync": { planType: PlanType.CLOUD_SYNC, product: Product.POINTRON },
      nucleus: { planType: PlanType.NUCLEUS, product: Product.NUCLEUM }
    });
    const { plans } = createBillingCatalog("live_mode");
    expect(plans.map(({ planKey, metadata }) => [planKey, metadata])).toEqual(Object.entries(BILLING_PLAN_IDENTITIES));
  });

  it.each([
    { environment: "test_mode", key: "dodoTestProductId" },
    { environment: "live_mode", key: "dodoProductId" }
  ] as const)("sells every legacy Dodo product once in $environment", ({ environment, key }) => {
    expect(catalogRows(environment)).toEqual(legacyRows(key));
  });

  it("gives every price its own ID and every live product one price", () => {
    const prices = createBillingCatalog("live_mode").plans.flatMap((plan) => plan.prices);
    expect(new Set(prices.map(({ priceId }) => priceId)).size).toBe(prices.length);
    expect(new Set(prices.map(({ providerProductId }) => providerProductId)).size).toBe(prices.length);
  });

  it("renews only monthly prices and tags every other one", () => {
    for (const { priceId, interval, kind, eligibility } of createBillingCatalog("live_mode").plans.flatMap((plan) => plan.prices)) {
      expect(kind, priceId).toBe(interval === "month" ? "subscription" : "one_time");
      expect(eligibility === undefined, priceId).toBe(interval === "month");
    }
  });
});

describe("BillFn migration journal", () => {
  it("lists every migration in the order of its time, because Drizzle skips one older than the newest applied", () => {
    const folder = new URL("../../../services/account/drizzle/billfn/", import.meta.url);
    const { entries } = JSON.parse(fs.readFileSync(new URL("meta/_journal.json", folder), "utf8")) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    expect(entries.map(({ idx }) => idx)).toEqual(entries.map((_, index) => index));
    expect(entries.map(({ tag }) => `${tag}.sql`))
      .toEqual(fs.readdirSync(folder).filter((name) => name.endsWith(".sql")).sort(byText));
    for (const [index, { tag, when }] of entries.slice(1).entries()) {
      expect(when, `${tag} must be newer than ${entries[index].tag}`).toBeGreaterThan(entries[index].when);
    }
  });
});
