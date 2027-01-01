import type { BillFnInstance } from "@billfn/core";
import type { Adapter } from "@superfunctions/db";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createCapturedLogger, type CapturedLogger } from "../testing/logger.js";
import { createBillingCatalog, PRO_DODO_PRODUCTS } from "./catalog/catalog.js";
import { DISCOUNT_TIERS } from "./catalog/discount-tiers.js";
import { DISCOUNT_TIER_MODEL } from "./eligibility/discount-tiers.schema.js";
import { ACCOUNT_BILLING_BASE_PATH, createAccountBillFn } from "./server.js";

const authority = "https://billing.account.test";
const webhookSecret = ["whsec", Buffer.from("test-dodo-webhook-secret").toString("base64")].join("_");
const userId = "test-user";
const billingAccountId = `ba_user_${userId}`;
const prices = createBillingCatalog("test_mode").plans.flatMap(({ planKey, prices: planPrices }) =>
  planPrices.map(({ priceId, eligibility }) => ({ planKey, priceId, eligibility }))
);
const namespace = "billfn";

describe("plan prices", () => {
  let database: Adapter;
  let logger: CapturedLogger;
  let billing: BillFnInstance;
  let dodoFetch: MockInstance<typeof fetch>;

  /** The Dodo adapter keeps the `fetch` it finds when it is created, so the stub must come first. */
  beforeEach(() => {
    dodoFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ session_id: "test-checkout-session", checkout_url: "https://checkout.example.test" })
    );
    database = memoryAdapter({ debug: false });
    logger = createCapturedLogger();
    const session = async (request: Request) => ({
      actorId: request.headers.get("x-test-user"),
      scopes: ["nucleum:*"]
    });
    billing = createAccountBillFn({
      auth: {
        provider: { authenticate: session },
        authorizeMutation: session
      } as unknown as Parameters<typeof createAccountBillFn>[0]["auth"],
      database,
      regionId: "insouth",
      env: { BILLFN_DODO_API_KEY: "test-dodo-api-key", BILLFN_DODO_WEBHOOK_SECRET: webhookSecret },
      logger: logger.logger
    });
  });

  afterEach(() => {
    dodoFetch.mockRestore();
  });

  const post = (path: string, headers: Record<string, string>, body: string) =>
    billing.router.handle(new Request(new URL(`${ACCOUNT_BILLING_BASE_PATH}${path}`, authority), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body
    }));

  const checkout = (price: { planKey: string; priceId?: string; interval?: string }) =>
    post("/checkouts", { "x-test-user": userId }, JSON.stringify({ provider: "dodo", ...price }));

  const rows = (model: string) => database.findMany<Record<string, unknown>>({ model, where: [], namespace });

  /** Checkout is closed: BillFn stores no session, and Dodo is not asked. */
  async function expectCheckoutClosed(response: Response): Promise<void> {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "BILLFN_UNAUTHORIZED", message: "Checkout is not open to customers" }
    });
    expect(await rows("checkoutSessions")).toEqual([]);
    expect(dodoFetch).not.toHaveBeenCalled();
  }

  it.each([null, ...DISCOUNT_TIERS])("refuses checkout for every price to an account with the tier %s", async (tier) => {
    if (tier) await database.create({ model: DISCOUNT_TIER_MODEL, data: { userId, tier } });
    const { monthly, yearly, firstYearCode } = PRO_DODO_PRODUCTS.test_mode;
    const expectedProIds = [
      ...(monthly ? ["nucleus_pro_monthly"] : []),
      ...(yearly && firstYearCode ? ["nucleus_pro_yearly"] : [])
    ];
    expect(prices.filter(({ priceId }) => priceId.startsWith("nucleus_pro_")).map(({ priceId }) => priceId))
      .toEqual(expectedProIds);
    expect(prices).toHaveLength(15 + expectedProIds.length);
    for (const { planKey, priceId } of prices) await expectCheckoutClosed(await checkout({ planKey, priceId }));
    await expectCheckoutClosed(await checkout({ planKey: "pointron-sync", interval: "month" }));
  });

  it("offers no default yearly or lifetime price", async () => {
    for (const interval of ["year", "lifetime"]) {
      const response = await checkout({ planKey: "pointron-sync", interval });
      expect(response.status, interval).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "BILLFN_CATALOG_PRICE_NOT_FOUND" } });
    }
  });

  describe("with an active monthly subscription", () => {
    beforeEach(async () => {
      const times = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
      await database.create({
        model: "billingAccounts",
        data: { id: billingAccountId, ownerType: "user", ownerId: userId, ...times },
        namespace
      });
      await database.create({
        model: "subscriptions",
        data: {
          id: "test-subscription",
          billingAccountId,
          planKey: "memotron-sync",
          priceId: "memotron-sync_monthly",
          provider: "dodo",
          providerSubscriptionId: "test-provider-subscription",
          status: "active",
          autoRenew: true,
          ...times
        },
        namespace
      });
      await database.create({
        model: "entitlementSnapshots",
        data: {
          id: `ent_${billingAccountId}`,
          billingAccountId,
          planKey: "memotron-sync",
          status: "active",
          features: {},
          limits: {},
          effectiveAt: times.createdAt,
          ...times
        },
        namespace
      });
    });

    it("refuses a second checkout and keeps the access of the first", async () => {
      await expectCheckoutClosed(await checkout({ planKey: "nucleus", interval: "month" }));
      expect(await rows("subscriptions")).toMatchObject([{ planKey: "memotron-sync", status: "active" }]);
      expect(await rows("entitlementSnapshots")).toMatchObject([{ planKey: "memotron-sync", status: "active" }]);
    });

    it("refuses every discounted price as a plan change, also without the closed route", async () => {
      const discounted = prices.filter(({ eligibility }) => eligibility);
      expect(discounted.map(({ priceId }) => priceId).sort()).toEqual([
        "memotron-sync_lifetime_tier-35",
        "memotron-sync_lifetime_tier-50",
        "memotron-sync_yearly_tier-35",
        "memotron-sync_yearly_tier-50",
        "nucleus_lifetime_tier-35",
        "nucleus_lifetime_tier-50",
        "nucleus_yearly_tier-35",
        "nucleus_yearly_tier-50",
        "pointron-sync_lifetime_tier-35",
        "pointron-sync_lifetime_tier-50",
        "pointron-sync_yearly_tier-35",
        "pointron-sync_yearly_tier-50"
      ]);
      const { yearly, firstYearCode } = PRO_DODO_PRODUCTS.test_mode;
      expect(prices.filter(({ priceId }) => priceId === "nucleus_pro_yearly")).toEqual(
        yearly && firstYearCode ? [{ planKey: "nucleus", priceId: "nucleus_pro_yearly", eligibility: undefined }] : []
      );
      for (const { priceId: targetPriceId } of discounted) {
        await expect(billing.changeSubscription({
          subject: { actorId: userId },
          subscriptionId: "test-subscription",
          targetPriceId
        })).rejects.toMatchObject({ code: "BILLFN_PRICE_NOT_ELIGIBLE" });
      }
      expect(dodoFetch).not.toHaveBeenCalled();
    });

    it.each([
      { name: "a dearer plan", change: { targetPriceId: "nucleus_monthly" } },
      { name: "another plan at the same price", change: { targetPriceId: "pointron-sync_monthly" } },
      { name: "a discounted price", change: { targetPriceId: "nucleus_yearly_tier-50" } },
      { name: "another price at the next renewal", change: { targetPriceId: "nucleus_monthly", effectiveAt: "next_renewal" } },
      { name: "another price with a named proration", change: { targetPriceId: "nucleus_monthly", prorationBehavior: "none" } }
    ])("refuses a plan change to $name before Dodo is asked", async ({ change }) => {
      for (const path of ["/subscriptions/change", "/subscriptions/change/"]) {
        const response = await post(path, { "x-test-user": userId }, JSON.stringify({
          subscriptionId: "test-subscription",
          ...change
        }));
        expect(response.status, path).toBe(403);
        expect(await response.json()).toMatchObject({
          error: { code: "BILLFN_UNAUTHORIZED", message: "Plan changes are not available to customers" }
        });
      }
      expect(dodoFetch).not.toHaveBeenCalled();
      expect(await rows("subscriptions"))
        .toMatchObject([{ planKey: "memotron-sync", priceId: "memotron-sync_monthly", status: "active" }]);
    });

    it("advertises neither checkout nor plan changes", async () => {
      const response = await billing.router.handle(
        new Request(new URL(`${ACCOUNT_BILLING_BASE_PATH}/status`, authority), { headers: { "x-test-user": userId } })
      );
      const { data } = await response.json() as { data: { capabilities: string[] } };
      expect(data.capabilities).toContain("subscription.cancel");
      expect(data.capabilities).not.toContain("subscription.change");
      expect(data.capabilities).not.toContain("checkout.create");
    });
  });
});
