import type { BillFnEnvelope, BillFnInstance } from "@billfn/core";
import type { Logger } from "@logfn/core";
import type { Adapter } from "@superfunctions/db";
import type { BillingPlanKey } from "./catalog/catalog.js";
import type { DiscountTier } from "./catalog/discount-tiers.js";
import { DISCOUNT_TIER_MODEL } from "./eligibility/discount-tiers.schema.js";

/** The plan of the signup trial; Nucleus includes Memotron and Pointron. */
const SIGNUP_TRIAL_PLAN: BillingPlanKey = "nucleus";
const SIGNUP_TRIAL_MS = 14 * 24 * 60 * 60 * 1000;
const SIGNUP_DISCOUNT_TIER: DiscountTier = 35;

/** Dependencies of the signup benefits. */
export interface CreateSignupBenefitsInput {
  /** The regional BillFn instance, or null where billing is switched off. */
  getBillFn: () => Promise<BillFnInstance | null>;
  /** The regional account database, which holds the discount tiers. */
  database: Adapter;
  logger: Logger;
}

/**
 * Gives a user the signup benefits that are still missing; it never rejects.
 * `onComplete` marks a call for an account that still waits for them. It runs only when the
 * user has both, and its failure is logged like any other step. `isWaiting` is asked first
 * where it is not known that the account still waits; if it says no, nothing else happens.
 */
export type GrantSignupBenefits = (
  userId: string,
  onComplete?: () => Promise<void>,
  isWaiting?: () => Promise<boolean>
) => Promise<void>;

/**
 * Creates the step that gives a new account its first-purchase discount and its
 * 14-day trial. The discount is written first, so an account that has its trial
 * is complete and a repeated call leaves it alone. An account that still waits
 * for its benefits may have its trial from elsewhere, so its discount is made
 * sure of as well. An account that already has a discount keeps it. Where
 * billing is switched off nothing is written. A failure is logged with only the
 * step and error code, because the message of a failed query quotes the user ID.
 */
export function createSignupBenefits({
  getBillFn,
  database,
  logger
}: CreateSignupBenefitsInput): GrantSignupBenefits {
  return async (userId, onComplete, isWaiting) => {
    let step = "mark";
    try {
      if (isWaiting && !(await isWaiting())) return;
      step = "lookup";
      const billing = await getBillFn();
      if (!billing) return;
      const subject = { principalId: userId };
      const { billingAccount, grants } = readData(await billing.getEntitlements(subject));
      const hasTrial = grants.some(({ kind }) => kind === "trial");
      if (!hasTrial || onComplete) {
        step = "discount";
        await database.upsert({
          model: DISCOUNT_TIER_MODEL,
          where: [{ field: "userId", operator: "eq", value: userId }],
          create: { userId, tier: SIGNUP_DISCOUNT_TIER },
          update: {}
        });
      }
      if (!hasTrial) {
        step = "trial";
        try {
          readData(await billing.services.grants.create({
            billingAccountId: billingAccount.id,
            subject,
            planKey: SIGNUP_TRIAL_PLAN,
            kind: "trial",
            expiresAt: new Date(Date.now() + SIGNUP_TRIAL_MS).toISOString(),
            operator: { id: "authfn-signup", type: "service" },
            reason: "14-day trial of a new account"
          }));
        } catch (error) {
          if (!isTrialAlreadyGranted(error)) throw error;
        }
      }
      step = "completion";
      await onComplete?.();
    } catch (error) {
      logger.error("nucleus account signup benefit failed", { step, code: errorCode(error) });
    }
  };
}

/** The data of a BillFn answer; an error answer is thrown, as BillFn's own calls throw theirs. */
function readData<T>(answer: BillFnEnvelope<T>): T {
  if (!answer.ok) throw new Error("BillFn refused the request", { cause: answer.error });
  return answer.data;
}

/** Whether BillFn refused the trial because a simultaneous call granted it first. */
function isTrialAlreadyGranted(error: unknown): boolean {
  return isTrialConflictRecord(error) || (isRecord(error) && isTrialConflictRecord(error.cause));
}

function isTrialConflictRecord(value: unknown): boolean {
  if (!isRecord(value) || value.code !== "BILLFN_CONFLICT") return false;
  return isRecord(value.details) && value.details.reason === "trial_already_granted";
}

/** The BillFn, PostgreSQL or connection code of an error. Drizzle keeps the code on the error's cause. */
function errorCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && isRecord(current); depth += 1) {
    if (typeof current.code === "string" && current.code.length > 0) return current.code;
    if (!isRecord(current.cause)) break;
    current = current.cause;
  }
  return error instanceof Error ? error.name : "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
