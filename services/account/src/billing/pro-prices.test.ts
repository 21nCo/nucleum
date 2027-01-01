import type { BillFnCatalog } from "@billfn/core";
import { PRO_PRICE_IDS } from "@nucleum/schema/account/subscription";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { describe, expect, it } from "vitest";
import { createCapturedLogger } from "../testing/logger.js";
import {
  createBillingCatalog,
  isSoldToNewCustomers,
  PRO_DODO_PRODUCTS,
  type DodoEnvironment,
  type ProDodoProducts
} from "./catalog/catalog.js";
import { ACCOUNT_BILLING_BASE_PATH, createAccountBillFn } from "./server.js";

const environments = ["test_mode", "live_mode"] as const;
const created: ProDodoProducts = {
  monthly: "fake-pro-monthly",
  yearly: "fake-pro-yearly",
  firstYearCode: "FAKE-FIRST-YEAR"
};
const missing: ProDodoProducts = { monthly: null, yearly: null, firstYearCode: null };

const allPrices = (catalog: BillFnCatalog) => catalog.plans.flatMap(({ prices }) => prices);
const proPriceIds = (catalog: BillFnCatalog) =>
  allPrices(catalog).map(({ priceId }) => priceId).filter((id) => PRO_PRICE_IDS.some((proId) => proId === id));

/** Builds checkout against fake products without leaving any changes to the environment's catalog. */
function checkoutFromCatalog(environment: DodoEnvironment, products: ProDodoProducts) {
  const session = async () => ({ actorId: "test-user", scopes: ["nucleum:*"] });
  const database = memoryAdapter({ debug: false });
  const original = PRO_DODO_PRODUCTS[environment];
  PRO_DODO_PRODUCTS[environment] = products;
  try {
    const billing = createAccountBillFn({
      auth: {
        provider: { authenticate: session },
        authorizeMutation: session
      } as unknown as Parameters<typeof createAccountBillFn>[0]["auth"],
      database,
      regionId: "insouth",
      env: {
        BILLFN_DODO_ENVIRONMENT: environment,
        BILLFN_DODO_API_KEY: "test-dodo-api-key",
        BILLFN_DODO_WEBHOOK_SECRET: ["whsec", Buffer.from("test-dodo-webhook-secret").toString("base64")].join("_")
      },
      logger: createCapturedLogger().logger
    });
    const postCheckout = (init: RequestInit) => billing.router.handle(
      new Request(`https://billing.account.test${ACCOUNT_BILLING_BASE_PATH}/checkouts`, {
        method: "POST",
        ...init
      })
    );
    const checkout = (priceId: string) => postCheckout({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "dodo", planKey: "nucleus", priceId })
    });
    return { database, checkout, postCheckout };
  } finally {
    PRO_DODO_PRODUCTS[environment] = original;
  }
}

describe.each(environments)("new Pro prices in %s", (environment) => {
  it("sells Pro for $30 a month or $300 a year, renewing and without a discount tag", () => {
    const [monthly, yearly] = allPrices(createBillingCatalog(environment, created))
      .filter(({ priceId }) => PRO_PRICE_IDS.some((id) => id === priceId));
    expect(monthly).toEqual({
      priceId: "nucleus_pro_monthly",
      provider: "dodo",
      providerProductId: "fake-pro-monthly",
      currency: "USD",
      amount: 30,
      kind: "subscription",
      interval: "month"
    });
    expect(yearly).toEqual({
      priceId: "nucleus_pro_yearly",
      provider: "dodo",
      providerProductId: "fake-pro-yearly",
      currency: "USD",
      amount: 300,
      kind: "subscription",
      interval: "year",
      metadata: { firstYearAmount: 195 }
    });
  });

  it("sells new customers no Nucleus price but the new ones, and keeps every old price readable", () => {
    const before = createBillingCatalog(environment, missing);
    const after = createBillingCatalog(environment, created);
    expect(allPrices(after)).toEqual(expect.arrayContaining(allPrices(before)));
    expect(allPrices(after)).toHaveLength(allPrices(before).length + 2);

    const sold = (planKey: string) => after.plans
      .filter((plan) => plan.planKey === planKey)
      .flatMap(({ prices }) => prices.map(({ priceId }) => priceId))
      .filter((priceId) => isSoldToNewCustomers(after, priceId));
    expect(sold("nucleus")).toEqual([...PRO_PRICE_IDS]);
    expect(sold("memotron-sync")).toHaveLength(5);
    expect(sold("pointron-sync")).toHaveLength(5);
  });

  it("offers the new monthly price first, because BillFn sells the first untagged one by default", () => {
    const nucleus = createBillingCatalog(environment, created).plans.find(({ planKey }) => planKey === "nucleus");
    expect(nucleus?.prices.find(({ interval, eligibility }) => interval === "month" && !eligibility)?.priceId)
      .toBe("nucleus_pro_monthly");
  });

  it.each([
    { name: "the monthly price", change: { monthly: null }, listed: ["nucleus_pro_yearly"] },
    { name: "the yearly price", change: { yearly: null }, listed: ["nucleus_pro_monthly"] },
    { name: "the first-year code", change: { firstYearCode: null }, listed: ["nucleus_pro_monthly"] }
  ])("does not list a price while $name is not created", ({ change, listed }) => {
    const catalog = createBillingCatalog(environment, { ...created, ...change });
    expect(proPriceIds(catalog)).toEqual(listed);
    expect(isSoldToNewCustomers(catalog, "nucleus_monthly")).toBe(true);
  });

  it("refuses a checkout for a new Pro price that is not listed", async () => {
    const { checkout } = checkoutFromCatalog(environment, missing);
    for (const priceId of PRO_PRICE_IDS) {
      const response = await checkout(priceId);
      expect(response.status, priceId).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "BILLFN_VALIDATION_ERROR", message: `Price ${priceId} is not a dodo price of plan nucleus` }
      });
    }
  });

  it("refuses new checkouts at retired Nucleus prices before creating a billing account", async () => {
    const { checkout, database } = checkoutFromCatalog(environment, created);
    const legacyPrices = createBillingCatalog(environment, missing).plans.find(
      ({ planKey }) => planKey === "nucleus"
    )!.prices;
    for (const { priceId } of legacyPrices) {
      const response = await checkout(priceId);
      expect(response.status, priceId).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "BILLFN_UNAUTHORIZED", details: { priceId, reason: "retired-price" } }
      });
    }
    expect(await database.findMany({ model: "billingAccounts", where: [], namespace: "billfn" })).toEqual([]);
  });

  it("lists no Pro prices when both products and the code are missing", () => {
    expect(proPriceIds(createBillingCatalog(environment, missing))).toEqual([]);
  });
});

it.each([true, false])("limits checkout body bytes with content-length present: %s", async (declared) => {
  const { database, postCheckout } = checkoutFromCatalog("test_mode", created);
  const body = JSON.stringify({
    planKey: "nucleus",
    priceId: "nucleus_monthly",
    provider: "dodo",
    metadata: { note: "x".repeat(16_384) }
  });
  const headers = new Headers({ "content-type": "application/json" });
  if (declared) headers.set("content-length", String(Buffer.byteLength(body)));
  const response = await postCheckout({ headers, body });
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ ok: false, error: { code: "BILLFN_PAYLOAD_TOO_LARGE" } });
  expect(await database.findMany({ model: "billingAccounts", where: [], namespace: "billfn" })).toEqual([]);
});
