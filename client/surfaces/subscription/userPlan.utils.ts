import {
  determineIfPlanIsActive,
  determineIfSubscriptionExpired
} from "@nucleum/client/runtime/account/plan.utils";
import { LicenseType } from "@nucleum/client/runtime/account/account.type";
import type { BillFnCatalog, EntitledUserPlan } from "@nucleum/client/runtime/account/billfn-plan";
import { parseAndFormatDate } from "@21n/shared-utils/datetime/date-formatting";
import { enumToString } from "@21n/shared-utils/text.utils";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  PRO_PRICE_IDS,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
import { type IPlan } from "@nucleum/surfaces/subscription/plan-presentation.type";

const plans = import.meta.env?.VITE_PLANS;
let rates: number[] = [7, 60, 200, 15, 144, 450];
if (plans) {
  rates = plans.split(",").map((rate: string) => parseInt(rate));
}

export const SUBSCRIPTION_PLANS: IPlan[] = [
  {
    name: "sync",
    type: PlanType.CLOUD_SYNC,
    description: "Real-time sync across all devices",
    price: {
      [BillingCycle.MONTHLY]: rates[0],
      [BillingCycle.YEARLY]: rates[1],
      [BillingCycle.LIFETIME]: rates[2]
    },
    features: [
      {
        icon: "check-circle",
        label: "All core features"
      },
      {
        icon: "arrows-left-right",
        label: "Sync across all devices"
      },
      {
        icon: "file",
        label: "Unlimited storage for small files (< 25 MB)"
      },
      // {
      //   icon: "ph:lock-light",
      //   label: "End-to-end encryption"
      // },
      {
        icon: "database",
        label: "20 GB of included large file storage"
      },
      {
        icon: "at",
        label: "Email and community support"
      }
    ]
  },
  {
    name: "Nucleum",
    type: PlanType.NUCLEUS,
    description: "Everything productivity, single plan",
    price: {
      [BillingCycle.MONTHLY]: rates[3],
      [BillingCycle.YEARLY]: rates[4],
      [BillingCycle.LIFETIME]: rates[5]
    },
    features: [
      {
        icon: "check-circle",
        label: "Everything in Sync plan"
      },
      {
        icon: "database",
        label: "100 GB of included large file storage"
      },
      {
        icon: "sparkle",
        label: "Access to [Nucleum](https://nucleus.to) (Web app)"
      },
      // {
      //   icon: "ph:brain-light",
      //   label: "Access to MCP server *(coming soon)*"
      // },
      {
        icon: "clock",
        label: "Early access to new products, features"
      },
      {
        icon: "chat-three",
        label: "Priority chat support"
      },
      {
        icon: "support",
        label: "Support our [mission](https://21n.org)"
      }
    ],
    isPopular: true
  }
];

type PlanWithProPrice = IUserPlan & Pick<EntitledUserPlan, "proPriceId">;

/**
 * Callers pass the regional catalog when web purchases go through BillFn.
 * Legacy Nucleus customers and Apple purchases keep their existing offer.
 */
export function resolveOfferedPlans(
  currentPlan: PlanWithProPrice | undefined,
  isAppleContext: boolean,
  billFnCheckoutCatalog?: BillFnCatalog
): IPlan[] {
  if (!billFnCheckoutCatalog || isAppleContext || isNucleusCustomer(currentPlan)) {
    return SUBSCRIPTION_PLANS;
  }
  const prices = billFnCheckoutCatalog.plans.find(
    ({ metadata }) => metadata?.planType === PlanType.NUCLEUS
  )?.prices;
  const [monthlyId, yearlyId] = PRO_PRICE_IDS;
  const monthly = prices?.find(
    ({ priceId, provider }) => priceId === monthlyId && provider === "dodo"
  );
  const yearly = prices?.find(
    ({ priceId, provider }) => priceId === yearlyId && provider === "dodo"
  );
  const firstYear = yearly?.metadata?.firstYearAmount;
  if (
    !monthly || !yearly || typeof firstYear !== "number" ||
    !Number.isFinite(firstYear) || firstYear <= 0 || firstYear >= yearly.amount
  ) {
    return SUBSCRIPTION_PLANS;
  }
  return [
    SUBSCRIPTION_PLANS[0],
    {
      ...SUBSCRIPTION_PLANS[1],
      price: {
        [BillingCycle.MONTHLY]: monthly.amount,
        [BillingCycle.YEARLY]: yearly.amount
      },
      firstYearDiscount: Math.round(100 * (1 - firstYear / yearly.amount))
    }
  ];
}

/** An active renewal can outlive a stale date kept by the legacy payment route. */
function isNucleusCustomer(plan: PlanWithProPrice | undefined) {
  if (plan?.plan !== PlanType.NUCLEUS || plan.proPriceId || plan.status === PlanStatus.REFUNDED) {
    return false;
  }
  if (plan.status === PlanStatus.ACTIVE && plan.isAutoRenew) return true;
  const { isExpired, isWithinBuffer } = determineIfSubscriptionExpired(plan);
  return !isExpired || !!isWithinBuffer;
}

/** Percent the yearly price saves against twelve monthly payments. */
export function resolveYearlySaving({ price }: IPlan) {
  const monthly = price[BillingCycle.MONTHLY] * 12;
  return Math.round((1 - price[BillingCycle.YEARLY] / monthly) * 100);
}

/** What a buyer of a renewing yearly plan pays today, what later years cost, and when it first renews. */
export function resolveYearlyTerms(
  { price, firstYearDiscount }: IPlan,
  currentPlan: IUserPlan | undefined,
  purchaseDate = new Date()
) {
  if (!firstYearDiscount) return undefined;
  const yearly = price[BillingCycle.YEARLY];
  const renewalDate = new Date(purchaseDate);
  renewalDate.setFullYear(renewalDate.getFullYear() + 1);
  return {
    firstYear: currentPlan?.discount?.first
      ? (yearly * (100 - firstYearDiscount)) / 100
      : yearly,
    yearly,
    renewalDate
  };
}

/** The terms of a renewing yearly plan in one sentence, shown before the payment. */
export function resolveYearlyTermsLabel(
  terms: NonNullable<ReturnType<typeof resolveYearlyTerms>>
) {
  return `$${terms.firstYear} today, then $${terms.yearly} every year from ${parseAndFormatDate(terms.renewalDate)}.`;
}

export function resolveLicenseString(userInfo: any) {
  if (userInfo?.licenseType) {
    switch (userInfo?.licenseType) {
      case LicenseType.EA_LIFETIME:
        return "Early Adopter - lifetime license";
      case LicenseType.EA_EXTENDED:
        return "Early Adopter - 2 years extended trial";
      case LicenseType.FREE:
        return "Free plan";
    }
  } else if (userInfo?.joinDate) {
    const joinDate = new Date(userInfo?.joinDate);
    const joinDateIsBeforeJan012024 = joinDate < new Date(2024, 1, 1);
    const joinDateIsBeforeNov132024 = joinDate < new Date(2024, 10, 13);
    const joinDateIsBeforeNov182024 = joinDate < new Date(2024, 10, 18);
    const joinDateIsBeforeDec012024 = joinDate < new Date(2024, 11, 1);
    if (joinDateIsBeforeJan012024) {
      return "Early Adopter - lifetime license";
    } else if (joinDateIsBeforeNov132024) {
      return "1 year free cloud sync 🎉 (First 500 early adopters)";
    } else if (joinDateIsBeforeNov182024) {
      return "4 mo free cloud sync 🎉 (First 1000 early adopters)";
    } else if (joinDateIsBeforeDec012024) {
      return "2 mo free cloud sync 🎉 (First 5000 users)";
    } else {
      return "Early Adopter - limited free cloud sync trial";
    }
  }
}

export function resolvePlanLabel(plan: IUserPlan | undefined) {
  if (!plan || !plan.plan) return "Unknown plan";
  if (plan.plan === PlanType.TRIAL) {
    const isActive = determineIfPlanIsActive(plan);
    if (!isActive) {
      return `Free trial expired - Please upgrade`;
    } else if (plan.trialPlan?.expiry) {
      return `Sync free trial (Expires ${parseAndFormatDate(
        new Date(plan.trialPlan?.expiry)
      )})`;
    } else {
      return `Sync free trial`;
    }
  } else if (
    plan.plan === PlanType.NUCLEUS ||
    plan.plan === PlanType.CLOUD_SYNC
  ) {
    if (
      plan.status === PlanStatus.REFUNDED ||
      plan.status === PlanStatus.CANCELLED
    ) {
      return `Plan cancelled`;
    } else if (plan.billingErrors) {
      return `Billing issue`;
    } else {
      return `${enumToString(plan.plan)} - ${plan.cycle} plan`;
    }
  } else {
    return `Unknown plan`;
  }
}

export function resolveDiscountLabel(plan: IUserPlan) {
  if (!plan?.discount) return null;
  if (plan.discount.first) {
    const discount = plan.discount.first;
    if (discount === 50) {
      return "As a early adopter, you get 50% off for annual/lifetime plans on your first purchase";
    } else if (discount === 35) {
      return "As a early member, you get 35% off for annual/lifetime plans on your first purchase";
    } else {
      return `You are eligible for a ${discount}% discount on your first purchase`;
    }
  }
  return null;
}

export function resolveNextRenewalDate(plan: PlanWithProPrice) {
  if (!plan || plan.plan === PlanType.TRIAL || plan.cycle === BillingCycle.LIFETIME)
    return null;
  if (plan.proPriceId && plan.cycle === BillingCycle.YEARLY && plan.renewalDate) {
    const renewalDate = new Date(plan.renewalDate);
    if (!Number.isNaN(renewalDate.getTime())) return renewalDate;
  }
  if (!plan.paymentDate) return null;
  const paymentDate = new Date(plan.paymentDate);
  let multiplier = 1;
  if (plan.cycle === BillingCycle.MONTHLY) {
    multiplier = 30;
  } else if (plan.cycle === BillingCycle.YEARLY) {
    multiplier = 365;
  }
  const nextRenewal = new Date(
    paymentDate.getTime() + 24 * 60 * 60 * 1000 * multiplier
  );
  return nextRenewal;
}
