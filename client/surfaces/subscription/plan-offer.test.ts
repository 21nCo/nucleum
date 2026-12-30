import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
import frontendConfig from "../../../services/frontend/config/environments.json";

const TODAY_OFFER = "7,60,200,15,144,450";
const NEW_PRO_OFFER = `${TODAY_OFFER},30,300`;
const TODAY = new Date("2026-12-30T12:00:00");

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
  it("keeps today's offer until the new Pro prices are configured", async () => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
      await loadOffer(TODAY_OFFER);
    expect(resolveOfferedPlans(trialWith(35), false)).toBe(SUBSCRIPTION_PLANS);
    expect(frontendConfig.defaultBuildEnv.VITE_PLANS).toBe(TODAY_OFFER);
  });

  it("offers Pro for $30 a month or $300 a year, and leaves Sync alone", async () => {
    const { resolveOfferedPlans, resolveYearlySaving, SUBSCRIPTION_PLANS } =
      await loadOffer(NEW_PRO_OFFER);
    const [sync, pro] = resolveOfferedPlans(trialWith(35), false);
    expect(sync).toBe(SUBSCRIPTION_PLANS[0]);
    expect(sync.price).toEqual({ monthly: 7, yearly: 60, lifetime: 200 });
    expect(pro.price).toEqual({ monthly: 30, yearly: 300 });
    expect([sync, pro].map(resolveYearlySaving)).toEqual([29, 17]);
  });

  it.each([
    { name: "a running customer", plan: paidPlan(PlanType.NUCLEUS) },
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
    expect(resolveOfferedPlans(plan, false)).toBe(SUBSCRIPTION_PLANS);
  });

  it.each([
    { name: "a Sync customer", plan: paidPlan(PlanType.CLOUD_SYNC) },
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
    expect(resolveOfferedPlans(plan, false)[1].price).toEqual({
      monthly: 30,
      yearly: 300
    });
  });

  it("keeps today's offer for Apple purchases", async () => {
    const { resolveOfferedPlans, SUBSCRIPTION_PLANS } =
      await loadOffer(NEW_PRO_OFFER);
    expect(resolveOfferedPlans(trialWith(35), true)).toBe(SUBSCRIPTION_PLANS);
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
    const [sync, pro] = resolveOfferedPlans(plan, false);
    expect(resolveYearlyTerms(pro, plan, TODAY)).toEqual({
      firstYear,
      yearly: 300,
      renewalDate: new Date("2027-12-30T12:00:00")
    });
    expect(resolveYearlyTerms(sync, plan, TODAY)).toBeUndefined();
  });

  it("promises an early account 50% on Sync only", async () => {
    const { resolveDiscountLabel } = await loadOffer(NEW_PRO_OFFER);
    expect(resolveDiscountLabel(trialWith(50))).toMatch(
      /^You get 50% off annual\/lifetime Sync plans, and 35% off your first year/
    );
  });

  it("names the renewal date the server gives for a yearly plan", async () => {
    const { resolveNextRenewalDate } = await loadOffer(TODAY_OFFER);
    const yearly = {
      cycle: BillingCycle.YEARLY,
      paymentDate: new Date("2027-12-30T12:00:00")
    };
    const renewalDate = new Date("2028-12-30T12:00:00");
    expect(
      resolveNextRenewalDate(paidPlan(PlanType.NUCLEUS, { ...yearly, renewalDate }))
    ).toEqual(renewalDate);
    expect(
      resolveNextRenewalDate(paidPlan(PlanType.NUCLEUS, yearly))
    ).toEqual(new Date(yearly.paymentDate.getTime() + 365 * 86_400_000));
  });
});
