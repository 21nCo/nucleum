import type { PlanType, BillingCycle } from "@nucleum/schema/account/subscription";

export interface IPlan {
  name: string;
  type: PlanType;
  description: string;
  /** A plan without a lifetime price is not sold for a lifetime. */
  price: Record<BillingCycle.MONTHLY | BillingCycle.YEARLY, number> &
    Partial<Record<BillingCycle.LIFETIME, number>>;
  /** Exact introductory amount for eligible buyers, present only on the new Pro offer. */
  firstYearAmount?: number;
  features: {
    icon: string;
    label: string;
  }[];
  isPopular?: boolean;
}
