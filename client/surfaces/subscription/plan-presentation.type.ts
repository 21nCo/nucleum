import type { PlanType, BillingCycle } from "@nucleum/schema/account/subscription";

export interface IPlan {
  name: string;
  type: PlanType;
  description: string;
  /** A plan without a lifetime price is not sold for a lifetime. */
  price: Record<BillingCycle.MONTHLY | BillingCycle.YEARLY, number> &
    Partial<Record<BillingCycle.LIFETIME, number>>;
  /**
   * Percent an account with a first-purchase discount saves on the first year of
   * a yearly plan that renews. It replaces the account's own discount, and only
   * the new Pro offer carries it.
   */
  firstYearDiscount?: number;
  features: {
    icon: string;
    label: string;
  }[];
  isPopular?: boolean;
}
