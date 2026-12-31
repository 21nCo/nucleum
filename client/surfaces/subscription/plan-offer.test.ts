import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
import { PaymentProvider } from "@nucleum/schema/account/payment-provider";
import frontendConfig from "../../../services/frontend/config/environments.json";

const TODAY_OFFER = "7,60,200,15,144,450";
const NEW_PRO_OFFER = `${TODAY_OFFER},30,300`;
const TODAY = new Date("2026-12-30T12:00:00");
const proPrices = { monthly: 30, yearly: 300, firstYear: 195 };

async function loadOffer(rates: string) {
  vi.stubEnv("VITE_PLANS", rates);
  return import("./userPlan.utils");
}

function trialWith(discount?: number): IUserPlan {
  return {
    plan: PlanType.TRIAL,
    discount: discount ? { first: discount } : undefined
  };
}

function paidPlan(plan: PlanType, rest: Partial<IUserPlan> = {}): IUserPlan {
  return {
    plan,
    cycle: BillingCycle.MONTHLY,
    status: PlanStatus.ACTIVE,
    paymentDate: new Date("2026-12-20T12:00:00"),
    discount: { first: 50 },
    ...rest
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: TODAY, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("offered plans", () => {
  it("keeps today's offer with legacy checkout, even when VITE_PLANS adds new rates", async () => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
      await loadOffer(NEW_PRO_OFFER);
    expect(resolveOfferedPlans(trialWith(35), false)).toBe(SUBSCRIPTION_PLANS);
    expect(frontendConfig.defaultBuildEnv.VITE_PLANS).toBe(TODAY_OFFER);
  });

  it.each([NaN, 0, 300, 301])(
    "keeps today's offer when the resolved first-year amount is %s",
    async (firstYear) => {
      const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
        await loadOffer(NEW_PRO_OFFER);
      expect(resolveOfferedPlans(trialWith(35), false, { ...proPrices, firstYear }))
        .toBe(SUBSCRIPTION_PLANS);
    }
  );

  it("offers Pro for $30 a month or $300 a year, and leaves Sync alone", async () => {
    const { resolveOfferedPlans, resolveYearlySaving, SUBSCRIPTION_PLANS } =
      await loadOffer(TODAY_OFFER);
    const [sync, pro] = resolveOfferedPlans(trialWith(35), false, proPrices);
    expect(sync).toBe(SUBSCRIPTION_PLANS[0]);
    expect(sync.price).toEqual({ monthly: 7, yearly: 60, lifetime: 200 });
    expect(pro.price).toEqual({ monthly: 30, yearly: 300 });
    expect([sync, pro].map(resolveYearlySaving)).toEqual([29, 17]);
  });

  it.each(["monthly", "yearly"] as const)("rejects invalid Pro %s prices", async (cycle) => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } = await loadOffer(NEW_PRO_OFFER);
    for (const amount of [NaN, Infinity, 0, -1]) {
      expect(resolveOfferedPlans(trialWith(35), false, { ...proPrices, [cycle]: amount }))
        .toBe(SUBSCRIPTION_PLANS);
    }
  });

  it.each([
    { name: "a running customer", plan: paidPlan(PlanType.NUCLEUS) },
    {
      name: "an active renewing customer whose stored date is stale",
      plan: paidPlan(PlanType.NUCLEUS, {
        isAutoRenew: true,
        renewalDate: new Date("2026-02-01T12:00:00")
      })
    },
    {
      name: "a lifetime customer",
      plan: paidPlan(PlanType.NUCLEUS, { cycle: BillingCycle.LIFETIME })
    },
    {
      name: "a customer who cancelled and still has paid time",
      plan: paidPlan(PlanType.NUCLEUS, { status: PlanStatus.CANCELLED })
    }
  ])("keeps the old Nucleus prices for $name", async ({ plan }) => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
      await loadOffer(NEW_PRO_OFFER);
    expect(resolveOfferedPlans(plan, false, proPrices)).toBe(SUBSCRIPTION_PLANS);
  });

  it.each([
    { name: "a Sync customer", plan: paidPlan(PlanType.CLOUD_SYNC) },
    {
      name: "an active Pro customer",
      plan: {
        ...paidPlan(PlanType.NUCLEUS, { isAutoRenew: true }),
        proPriceId: "nucleus_pro_monthly" as const
      }
    },
    {
      name: "a refunded Nucleus customer",
      plan: paidPlan(PlanType.NUCLEUS, { status: PlanStatus.REFUNDED })
    },
    {
      name: "a Nucleus customer whose paid time is long over",
      plan: paidPlan(PlanType.NUCLEUS, {
        paymentDate: new Date("2026-01-01T12:00:00")
      })
    }
  ])("offers new Pro to $name", async ({ plan }) => {
    const { resolveOfferedPlans } = await loadOffer(NEW_PRO_OFFER);
    expect(resolveOfferedPlans(plan, false, proPrices)[1].price).toEqual({
      monthly: 30,
      yearly: 300
    });
  });

  it("keeps today's offer for Apple purchases", async () => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
      await loadOffer(NEW_PRO_OFFER);
    expect(resolveOfferedPlans(trialWith(35), true, proPrices)).toBe(SUBSCRIPTION_PLANS);
  });
});

describe("yearly terms", () => {
  it.each([
    { name: "a new account", plan: trialWith(35), firstYear: 195 },
    { name: "an early account", plan: trialWith(50), firstYear: 195 },
    {
      name: "an early account that has paid before",
      plan: paidPlan(PlanType.CLOUD_SYNC),
      firstYear: 195
    },
    { name: "an account without a discount", plan: trialWith(), firstYear: 300 }
  ])("charges $name $firstYear dollars now, then 300 a year", async ({ plan, firstYear }) => {
    const { resolveOfferedPlans, resolveYearlyTerms } =
      await loadOffer(NEW_PRO_OFFER);
    const [sync, pro] = resolveOfferedPlans(plan, false, proPrices);
    expect(resolveYearlyTerms(pro, plan, TODAY)).toEqual({
      firstYear,
      yearly: 300,
      renewalDate: new Date("2027-12-30T12:00:00")
    });
    expect(resolveYearlyTerms(sync, plan, TODAY)).toBeUndefined();
  });

  it("keeps the existing first-purchase discount banner with legacy checkout", async () => {
    const { resolveDiscountLabel } = await loadOffer(NEW_PRO_OFFER);
    expect(resolveDiscountLabel(trialWith(50))).toBe(
      "As a early adopter, you get 50% off for annual/lifetime plans on your first purchase"
    );
  });

  it.each([199.95, 299.99])("shows the exact introductory charge of $%s", async (firstYear) => {
    const { resolveOfferedPlans, resolveYearlyTerms } = await loadOffer(NEW_PRO_OFFER);
    const plan = trialWith(50);
    const [, pro] = resolveOfferedPlans(plan, false, { ...proPrices, firstYear });
    expect(resolveYearlyTerms(pro, plan, TODAY)?.firstYear).toBe(firstYear);
  });

  it("uses the monthly Pro provider date for a 31-day billing period", async () => {
    const { resolveNextRenewalDate } = await loadOffer(TODAY_OFFER);
    const monthly = paidPlan(PlanType.NUCLEUS, {
      paymentDate: new Date("2026-12-20T12:00:00"),
      renewalDate: new Date("2027-01-20T12:00:00")
    });
    const pro = { ...monthly, proPriceId: "nucleus_pro_monthly" as const };
    const fallbackDate = new Date("2027-01-19T12:00:00");
    expect(resolveNextRenewalDate(pro)).toEqual(monthly.renewalDate);
    expect(resolveNextRenewalDate({ ...pro, renewalDate: new Date(NaN) })).toEqual(fallbackDate);
    expect(resolveNextRenewalDate(monthly)).toEqual(fallbackDate);
  });

  it("ends a cancelled Pro plan with its entitlement, and leaves other plans alone", async () => {
    const { resolveNextRenewalDate } = await loadOffer(TODAY_OFFER);
    const renewalDate = new Date("2027-01-20T12:00:00");
    const entitlementExpiresAt = new Date("2027-01-25T12:00:00");
    const legacyDate = new Date("2027-01-19T12:00:00");
    const cancelled = {
      ...paidPlan(PlanType.NUCLEUS, { status: PlanStatus.CANCELLED, renewalDate }),
      entitlementExpiresAt
    };
    const pro = { ...cancelled, proPriceId: "nucleus_pro_monthly" as const };
    expect(resolveNextRenewalDate(pro)).toEqual(entitlementExpiresAt);
    expect(resolveNextRenewalDate({ ...pro, status: PlanStatus.ACTIVE })).toEqual(renewalDate);
    for (const missing of [undefined, new Date(NaN)]) {
      expect(resolveNextRenewalDate({ ...pro, entitlementExpiresAt: missing })).toEqual(renewalDate);
    }
    expect(resolveNextRenewalDate(cancelled)).toEqual(legacyDate);
    expect(resolveNextRenewalDate({ ...cancelled, plan: PlanType.CLOUD_SYNC })).toEqual(legacyDate);
  });

  it("uses the provider's yearly date for Pro and keeps the legacy calculation for Apple", async () => {
    const { resolveNextRenewalDate } = await loadOffer(TODAY_OFFER);
    const yearly = {
      cycle: BillingCycle.YEARLY,
      paymentDate: new Date("2027-12-30T12:00:00")
    };
    const renewalDate = new Date("2028-12-30T12:00:00");
    const yearlyPro = {
      ...paidPlan(PlanType.NUCLEUS, yearly),
      proPriceId: "nucleus_pro_yearly" as const
    };
    expect(
      resolveNextRenewalDate({ ...yearlyPro, renewalDate })
    ).toEqual(renewalDate);
    const legacyRenewal = new Date(yearly.paymentDate.getTime() + 365 * 86_400_000);
    expect(resolveNextRenewalDate(yearlyPro)).toEqual(legacyRenewal);
    expect(resolveNextRenewalDate(paidPlan(PlanType.NUCLEUS, {
      ...yearly, renewalDate, provider: PaymentProvider.APPLE
    }))).toEqual(legacyRenewal);
  });
});
