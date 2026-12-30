import type { BillFnCatalog, BillFnPriceDefinition } from "@billfn/core";
import { BillingCycle, PlanType } from "@nucleum/schema/account/subscription";
import { Product } from "@nucleum/schema/product.type";
import { DISCOUNT_TIERS, discountTierTag, type DiscountTier } from "./discount-tiers.js";

/** The Dodo environment whose product IDs a catalog sells. */
export type DodoEnvironment = "test_mode" | "live_mode";

type DodoProductIds = Record<DodoEnvironment, string>;
type DiscountedCycle = BillingCycle.YEARLY | BillingCycle.LIFETIME;

interface PlanSource {
  planType: PlanType.CLOUD_SYNC | PlanType.NUCLEUS;
  product: Product;
  displayName: string;
  /** Undiscounted list prices in US dollars; the Dodo product sets what the customer pays. */
  listPrice: Record<BillingCycle, number>;
  monthly: DodoProductIds;
  discounted: Record<DiscountTier, Record<DiscountedCycle, DodoProductIds>>;
}

const SYNC_LIST_PRICE = { monthly: 7, yearly: 60, lifetime: 200 };
const NUCLEUS_LIST_PRICE = { monthly: 15, yearly: 144, lifetime: 450 };

/**
 * The plans Nucleum sells and their Dodo products. Both sync plans are
 * `PlanType.CLOUD_SYNC`, so only the pair of plan type and product names a plan.
 *
 * In test mode the Memotron and Pointron sync plans share one Dodo product for
 * the 50% yearly price and one for the 50% lifetime price. Each plan still has
 * its own price: a test-mode webhook for a shared product names no single plan,
 * so BillFn keeps the price saved with the checkout or subscription. Every live
 * product belongs to one price.
 */
const PLAN_SOURCES = {
  "memotron-sync": {
    planType: PlanType.CLOUD_SYNC,
    product: Product.MEMOTRON,
    displayName: "Memotron Sync",
    listPrice: SYNC_LIST_PRICE,
    monthly: { test_mode: "pdt_MYtXY6cpkOmjEXo269U4N", live_mode: "pdt_xTFstdD3cBAmYZKlEI2TV" },
    discounted: {
      50: {
        yearly: { test_mode: "pdt_3ATqV7f09SUMeSVN8joDD", live_mode: "pdt_DH5NSdxU0mcyv8yjfMnqM" },
        lifetime: { test_mode: "pdt_cNJvkU7N8lRjCQjAuVmy9", live_mode: "pdt_IPgZlItI9cBGMBHAj42ia" }
      },
      35: {
        yearly: { test_mode: "pdt_TOLdH2hskLlGQ1pxEEkSH", live_mode: "pdt_tCMjSn3DStHziY4G2cdve" },
        lifetime: { test_mode: "pdt_biVLxJLLWGTLxQKB57Syn", live_mode: "pdt_4TCQNdEKSucBmCHUCfMts" }
      }
    }
  },
  "pointron-sync": {
    planType: PlanType.CLOUD_SYNC,
    product: Product.POINTRON,
    displayName: "Pointron Sync",
    listPrice: SYNC_LIST_PRICE,
    monthly: { test_mode: "pdt_pBoTXdFeWgAHrGCjDAVYi", live_mode: "pdt_UEuGjXjll9jo8nayERMsm" },
    discounted: {
      50: {
        yearly: { test_mode: "pdt_3ATqV7f09SUMeSVN8joDD", live_mode: "pdt_FqiPSb8fajdAsKxwjzkF8" },
        lifetime: { test_mode: "pdt_cNJvkU7N8lRjCQjAuVmy9", live_mode: "pdt_BfTG3nu8r9VdmNNWoIa8Q" }
      },
      35: {
        yearly: { test_mode: "pdt_4y61JxSOOcNQeqOHwrxZF", live_mode: "pdt_1ECJfhNg1dVBIRSWSZnqJ" },
        lifetime: { test_mode: "pdt_vdYmzl4h8nZbFsYQgwpZy", live_mode: "pdt_GJAEvMsvYXWJvUOXV0e4w" }
      }
    }
  },
  nucleus: {
    planType: PlanType.NUCLEUS,
    product: Product.NUCLEUM,
    displayName: "Nucleus",
    listPrice: NUCLEUS_LIST_PRICE,
    monthly: { test_mode: "pdt_Nvs8lfZ9Y99CRcixIP5qG", live_mode: "pdt_TTZcVyZgrA1Ih8xBrGGhh" },
    discounted: {
      50: {
        yearly: { test_mode: "pdt_jXYEJwqMoo7RpfVgokVtO", live_mode: "pdt_ejPppPH07UgI5DC0qnUDU" },
        lifetime: { test_mode: "pdt_gIRu875ZyIKNMR4U1q0UF", live_mode: "pdt_NUDpIXPeNf5wh4AIfIZnE" }
      },
      35: {
        yearly: { test_mode: "pdt_JN7Of2q0iLVj90hH102a9", live_mode: "pdt_FXWSeK6sr5IAUVpbtIk5q" },
        lifetime: { test_mode: "pdt_9x100GN44er5Z70i4ukme", live_mode: "pdt_h2qgOrJjR1IHPYoWT4IPM" }
      }
    }
  }
} satisfies Record<string, PlanSource>;

/**
 * What the owner creates at Dodo for the new Pro prices in one environment.
 * `null` means "not created yet"; it is never filled with an old or invented value.
 */
export interface ProDodoProducts {
  monthly: string | null;
  yearly: string | null;
  /** Discount code that takes `PRO_FIRST_YEAR_DISCOUNT` percent off one cycle of the yearly price. */
  firstYearCode: string | null;
}

/** The Dodo products of the new Pro prices, for each Dodo environment. */
export const PRO_DODO_PRODUCTS: Record<DodoEnvironment, ProDodoProducts> = {
  test_mode: { monthly: null, yearly: null, firstYearCode: null },
  live_mode: { monthly: null, yearly: null, firstYearCode: null }
};

/** The price IDs of new Pro, monthly and yearly. */
export const PRO_PRICE_IDS = ["nucleus_pro_monthly", "nucleus_pro_yearly"] as const;

const PRO_LIST_PRICE = { monthly: 30, yearly: 300 };

/**
 * What an account with any first-purchase discount saves on its first year of Pro,
 * in percent. An early adopter's 50% never applies to the new Pro prices.
 */
export const PRO_FIRST_YEAR_DISCOUNT = 35;

/** The BillFn plan keys Nucleum sells. */
export type BillingPlanKey = keyof typeof PLAN_SOURCES;

/** The plan type and product a BillFn plan key stands for. */
export interface BillingPlanIdentity {
  planType: PlanType.CLOUD_SYNC | PlanType.NUCLEUS;
  product: Product;
}

const planEntries = Object.entries(PLAN_SOURCES) as [BillingPlanKey, PlanSource][];

/** The plan type and product of every BillFn plan key; each plan also carries its pair as catalog metadata. */
export const BILLING_PLAN_IDENTITIES = Object.fromEntries(
  planEntries.map(([planKey, { planType, product }]) => [planKey, { planType, product }])
) as Record<BillingPlanKey, BillingPlanIdentity>;

/**
 * The BillFn catalog for one Dodo environment. Monthly prices are open to
 * everyone. Yearly and lifetime exist only at a first-purchase discount, so
 * each carries the tag of its tier. BillFn sells a tagged price only through
 * the host's `checkout.isPriceEligible`, which the account service does not set
 * yet, so it refuses every one of them. `createAccountBillFn` keeps checkout
 * closed for every price, monthly included. Monthly prices and the new yearly Pro
 * price renew; every other yearly plan is a one-time payment, as in the legacy checkout.
 *
 * The new Pro prices belong to the `nucleus` plan under their own price IDs, which
 * tell new Pro customers from present Nucleus customers. A price is listed only once
 * it exists at Dodo, so BillFn refuses a checkout for a missing one. They come first,
 * because BillFn sells the first untagged price of an interval by default. The old
 * Nucleus prices stay listed, because present customers' subscriptions name them.
 * `isSoldToNewCustomers` says which prices a new customer may buy.
 *
 * The one-time yearly prices take their one-year term from BILL-99, which comes
 * before checkout opens.
 */
export function createBillingCatalog(
  environment: DodoEnvironment,
  proProducts: ProDodoProducts = PRO_DODO_PRODUCTS[environment]
): BillFnCatalog {
  return {
    plans: planEntries.map(([planKey, source]) => ({
      productKey: source.product,
      planKey,
      displayName: source.displayName,
      features: {},
      limits: {},
      metadata: { ...BILLING_PLAN_IDENTITIES[planKey] },
      prices: [
        ...(planKey === "nucleus" ? proPrices(proProducts) : []),
        {
          priceId: `${planKey}_monthly`,
          provider: "dodo",
          providerProductId: source.monthly[environment],
          currency: "USD",
          amount: source.listPrice.monthly,
          kind: "subscription",
          interval: "month"
        },
        ...DISCOUNT_TIERS.flatMap((tier) => [
          discountedPrice(planKey, source, tier, BillingCycle.YEARLY, environment),
          discountedPrice(planKey, source, tier, BillingCycle.LIFETIME, environment)
        ])
      ]
    }))
  };
}

/**
 * Whether a new customer may buy a catalog price. Once both new Pro prices are
 * listed, the old Nucleus prices, lifetime included, are for present customers only.
 */
export function isSoldToNewCustomers(catalog: BillFnCatalog, priceId: string): boolean {
  const plan = catalog.plans.find(({ prices }) => prices.some((price) => price.priceId === priceId));
  if (!plan) return false;
  const isNewProOnSale = PRO_PRICE_IDS.every((id) => plan.prices.some((price) => price.priceId === id));
  return !isNewProOnSale || PRO_PRICE_IDS.some((id) => id === priceId);
}

/** The new Pro prices that exist at Dodo. Yearly also needs its code, or a new account would pay the full first year. */
function proPrices({ monthly, yearly, firstYearCode }: ProDodoProducts): BillFnPriceDefinition[] {
  const [monthlyId, yearlyId] = PRO_PRICE_IDS;
  const firstYearAmount = (PRO_LIST_PRICE.yearly * (100 - PRO_FIRST_YEAR_DISCOUNT)) / 100;
  const renewing = { provider: "dodo", currency: "USD", kind: "subscription" } as const;
  return [
    ...(monthly
      ? [{ ...renewing, priceId: monthlyId, providerProductId: monthly, amount: PRO_LIST_PRICE.monthly, interval: "month" as const }]
      : []),
    ...(yearly && firstYearCode
      ? [{ ...renewing, priceId: yearlyId, providerProductId: yearly, amount: PRO_LIST_PRICE.yearly, interval: "year" as const, metadata: { firstYearAmount } }]
      : [])
  ];
}

function discountedPrice(
  planKey: BillingPlanKey,
  source: PlanSource,
  tier: DiscountTier,
  cycle: DiscountedCycle,
  environment: DodoEnvironment
): BillFnPriceDefinition {
  const eligibility = discountTierTag(tier);
  return {
    priceId: `${planKey}_${cycle}_${eligibility}`,
    provider: "dodo",
    providerProductId: source.discounted[tier][cycle][environment],
    currency: "USD",
    amount: (source.listPrice[cycle] * (100 - tier)) / 100,
    kind: "one_time",
    interval: cycle === BillingCycle.YEARLY ? "year" : "lifetime",
    eligibility
  };
}
