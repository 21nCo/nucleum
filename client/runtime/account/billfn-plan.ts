import { toDateValue } from "@21n/shared-utils/datetime/date-arithmetic";
import type { BillFnClient } from "@billfn/client";
import { PaymentProvider } from "@nucleum/schema/account/payment-provider";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  TrialPlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";

type SuccessData<T> = Extract<T, { ok: true }> extends { data: infer Data }
  ? Data
  : never;

/** What BillFn answers for the signed-in account's entitlements. */
export type BillFnEntitlements = SuccessData<
  Awaited<ReturnType<BillFnClient["getEntitlements"]>>
>;

/** The plans the account service sells, as BillFn serves them. */
export type BillFnCatalog = SuccessData<
  Awaited<ReturnType<BillFnClient["getCatalog"]>>
>;

type EntitlementSnapshot = NonNullable<BillFnEntitlements["entitlements"]>;
type Subscription = NonNullable<BillFnEntitlements["subscription"]>;
type CatalogPlan = BillFnCatalog["plans"][number];

/** The catalog price IDs that distinguish paid Pro from legacy Nucleus. */
export const PRO_PRICE_IDS = ["nucleus_pro_monthly", "nucleus_pro_yearly"] as const;

/** The server's verdict on an account's entitlements. */
export type EntitlementStatus = EntitlementSnapshot["status"];

/** The app's plan with the entitlement status and expiry the server decided. */
export interface EntitledUserPlan extends IUserPlan {
  entitlementStatus: EntitlementStatus;
  /** Absent when the entitlement does not end, such as a lifetime plan. */
  entitlementExpiresAt?: Date;
  /** Only subscriptions on a new Pro price carry this marker. */
  proPriceId?: (typeof PRO_PRICE_IDS)[number];
}

const BILLING_CYCLES = {
  month: BillingCycle.MONTHLY,
  year: BillingCycle.YEARLY,
  lifetime: BillingCycle.LIFETIME
} satisfies Record<CatalogPlan["prices"][number]["interval"], BillingCycle>;

const PAYMENT_PROVIDERS = {
  dodo: PaymentProvider.SELF,
  stripe: PaymentProvider.SELF,
  polar: PaymentProvider.SELF,
  apple: PaymentProvider.APPLE,
  "google-play": PaymentProvider.GOOGLE,
  "microsoft-store": PaymentProvider.MICROSOFT
} satisfies Record<Subscription["provider"], PaymentProvider>;

/** Whether an entitlement status lets the account use its plan. */
export function doesEntitlementGrantAccess(status: EntitlementStatus): boolean {
  return status === "trialing" || status === "active" || status === "grace";
}

/**
 * Maps an account's BillFn entitlements to the app's plan. The plan type comes
 * from the metadata the account service puts on each catalog plan. Returns
 * `undefined` for an account that never had a plan, and throws for a plan key
 * whose type the catalog does not name, also when a trial supplies it.
 */
export function mapEntitlementsToUserPlan(
  data: BillFnEntitlements,
  catalog: BillFnCatalog
): EntitledUserPlan | undefined {
  const { entitlements } = data;
  if (!entitlements) return undefined;
  const catalogPlan = catalog.plans.find(
    ({ planKey }) => planKey === entitlements.planKey
  );
  const planType = catalogPlan?.metadata?.planType;
  if (
    !catalogPlan ||
    (planType !== PlanType.CLOUD_SYNC && planType !== PlanType.NUCLEUS)
  ) {
    throw new Error(`Unknown BillFn plan key: ${entitlements.planKey}`);
  }

  const expiresAt = toDateValue(entitlements.expiresAt);
  const entitlement = {
    entitlementStatus: entitlements.status,
    entitlementExpiresAt: expiresAt
  };
  if (isTrialEntitlement(entitlements, data.grants)) {
    return {
      ...entitlement,
      plan: PlanType.TRIAL,
      trialPlan: expiresAt && {
        plan: TrialPlanType.TWO_WEEKS,
        expiry: expiresAt
      }
    };
  }

  const subscription =
    !entitlements.grant &&
    data.subscription?.planKey === entitlements.planKey
      ? data.subscription
      : undefined;
  return {
    ...entitlement,
    plan: planType,
    status: doesEntitlementGrantAccess(entitlements.status)
      ? PlanStatus.ACTIVE
      : PlanStatus.CANCELLED,
    renewalDate: expiresAt,
    ...(subscription && mapSubscription(subscription, catalogPlan))
  };
}

/**
 * Whether a trial grant supplies the entitlement. A trial that ended carries no
 * `grant`, only the ID of the grant it came from.
 */
function isTrialEntitlement(
  entitlements: EntitlementSnapshot,
  grants: BillFnEntitlements["grants"]
): boolean {
  if (entitlements.grant) return entitlements.grant.kind === "trial";
  return grants.some(
    ({ id, kind }) =>
      kind === "trial" && entitlements.sourceEventId === `grant:${id}`
  );
}

/**
 * The billing details the app shows. Only a renewing price can be cancelled
 * ahead of its end; a one-time price never renews.
 */
function mapSubscription(
  subscription: Subscription,
  catalogPlan: CatalogPlan
): Partial<EntitledUserPlan> {
  const price = catalogPlan.prices.find(
    ({ priceId }) => priceId === subscription.priceId
  );
  const isCancelled =
    price?.kind === "subscription" && !subscription.autoRenew;
  const proPriceId = PRO_PRICE_IDS.find((id) => id === subscription.priceId);
  return {
    cycle: price && BILLING_CYCLES[price.interval],
    paymentDate: toDateValue(subscription.currentPeriodStart),
    provider: PAYMENT_PROVIDERS[subscription.provider],
    isAutoRenew: subscription.autoRenew,
    isCancelled,
    ...(proPriceId && { proPriceId }),
    ...(isCancelled && { status: PlanStatus.CANCELLED })
  };
}
