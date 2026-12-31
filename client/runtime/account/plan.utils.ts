import { PlanStatus, PlanType, BillingCycle, type IUserPlan } from "@nucleum/schema/account/subscription";
import type { EntitledUserPlan } from "@nucleum/client/runtime/account/billfn-plan";

/** A plan that carries the server's entitlement status when BillFn supplied it. */
type PlanWithOptionalEntitlement = IUserPlan &
  Partial<Pick<EntitledUserPlan, "entitlementStatus">>;

/**
 * Evaluates existing subscription eligibility rules without UI dependencies.
 * An entitlement the server reports as inactive is never active, whatever the
 * plan's own status says.
 */
export function determineIfPlanIsActive(plan: PlanWithOptionalEntitlement) {
  if (plan.entitlementStatus === "inactive") return false;
  if (plan.plan === PlanType.TRIAL && plan.trialPlan?.expiry) {
    const isExpired =
      new Date(plan.trialPlan.expiry).getTime() < new Date().getTime();
    return !isExpired;
  } else if (
    (plan.plan === PlanType.CLOUD_SYNC || plan.plan === PlanType.NUCLEUS) &&
    plan.billingErrors
  ) {
    return false;
  } else if (plan.status === PlanStatus.REFUNDED) {
    return false;
  }
  return true;
}

/** Evaluates existing subscription eligibility rules without UI dependencies. */
export function determineIfActiveSubscriber(plan: PlanWithOptionalEntitlement) {
  const isActive = determineIfPlanIsActive(plan);
  if (!isActive) return false;
  if (plan.plan === PlanType.CLOUD_SYNC || plan.plan === PlanType.NUCLEUS) {
    return true;
  }
  return false;
}

/** Evaluates existing subscription eligibility rules without UI dependencies. */
export function determineIfSubscriptionExpired(
  plan: IUserPlan & Pick<EntitledUserPlan, "entitlementExpiresAt">
) {
  if (plan.cycle === BillingCycle.LIFETIME)
    return {
      isExpired: false
    };
  if (plan.plan === PlanType.CLOUD_SYNC || plan.plan === PlanType.NUCLEUS) {
    const buffer = plan.status === PlanStatus.CANCELLED ? 2 : 7;
    const purchaseDate =
      typeof plan.paymentDate === "string"
        ? new Date(plan.paymentDate)
        : plan.paymentDate;
    const expiresAt = plan.entitlementExpiresAt ?? plan.renewalDate;
    const expiryDate = expiresAt
      ? new Date(expiresAt)
      : new Date(
          (purchaseDate?.getTime() ?? 0) +
            (plan.cycle === BillingCycle.MONTHLY
              ? 31 * 24 * 60 * 60 * 1000
              : 365 * 24 * 60 * 60 * 1000)
        );
    const isExpired =
      expiryDate.getTime() + 24 * 60 * 60 * 1000 < new Date().getTime();
    const isWithinBuffer =
      expiryDate.getTime() + buffer * 24 * 60 * 60 * 1000 >
      new Date().getTime();
    return {
      isExpired,
      isWithinBuffer
    };
  }
  return {
    isExpired: false
  };
}

/** Resolves the whole days remaining in an active trial plan without UI dependencies. */
export function resolveTrialDaysLeft(plan: IUserPlan) {
  if (plan.plan !== PlanType.TRIAL) return null;
  const trialPlan = plan.trialPlan;
  if (!trialPlan) return null;
  const expiry = new Date(trialPlan.expiry);
  const daysLeft = Math.ceil(
    (expiry.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)
  );
  return daysLeft;
}
