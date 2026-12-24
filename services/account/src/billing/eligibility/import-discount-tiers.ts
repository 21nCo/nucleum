import type { Adapter } from "@superfunctions/db";
import { PaymentProvider } from "@nucleum/schema/account/payment-provider";
import { PlanType } from "@nucleum/schema/account/subscription";
import { ACCOUNT_PURGE_SETTLE_MS } from "../../datafn/account-purges.js";
import { isDiscountTier, type DiscountTier } from "../catalog/discount-tiers.js";
import { DISCOUNT_TIER_MODEL } from "./discount-tiers.schema.js";

/**
 * Why an exported account gets no discount: `noTier` has none, `unknownTier`
 * has one Nucleum does not sell, `paid` already bought or was given a plan,
 * `unsettled` has a legacy transaction that may have been paid, and
 * `unreadable` has no plan record or transaction list to tell.
 */
export type NoDiscountReason = "noTier" | "unknownTier" | "paid" | "unsettled" | "unreadable";

/** A legacy tier export read by `parseLegacyTierExport`. */
export interface LegacyTierExport {
  accounts: { userId: string; tier: DiscountTier | NoDiscountReason }[];
  /** How many rows were refused because they carry no `actorId`. */
  unmapped: number;
}

/** Counts of one import run, without account identifiers. */
export interface DiscountTierImportResult {
  accounts: number;
  /** Rows without an `actorId`, and listed accounts that are not a user of the region. */
  unmapped: number;
  withoutDiscount: Record<NoDiscountReason, number>;
  inserted: number;
  updated: number;
  removed: number;
  unchanged: number;
}

/** What only a legacy payment or its cancellation writes to a plan record. */
const PAYMENT_FIELDS = ["transactionId", "paymentDate", "status"];
const INSERT_BATCH_SIZE = 500;
/**
 * The longest an import may take until its last check. With `COMMIT_WAIT_MS` it
 * ends before the purge of an account deleted meanwhile, so that purge also
 * removes a row the import added.
 */
const IMPORT_LIMIT_MS = ACCOUNT_PURGE_SETTLE_MS - 5 * 60 * 1000;
/**
 * The longest PostgreSQL waits for the import's next statement, its COMMIT
 * included, before it ends the session and rolls the import back.
 */
const COMMIT_WAIT_MS = 4 * 60 * 1000;

/**
 * Reads a legacy tier export: a JSON array with one
 * `{ "actorId", "userPlan", "transactions" }` per account of the region.
 * `actorId` is the account's AuthFn user ID from the approved identity mapping,
 * never the legacy user ID. `userPlan` is the whole legacy plan record, whose
 * `discount.first` is the tier. `transactions` lists every legacy transaction
 * of the account with its `status` and `provider`, and is empty when there is
 * none. The legacy backend keeps `discount.first` after a purchase and records
 * a payment on the transaction before the plan, so only an unpaid trial without
 * a transaction that may have been paid keeps its tier. A row without a mapped
 * `actorId` is refused and counted, never matched another way. A row that is
 * not an object, or a repeated `actorId`, fails the whole export. No error
 * quotes the export.
 */
export function parseLegacyTierExport(json: string): LegacyTierExport {
  const rows = parseJson(json);
  if (!Array.isArray(rows)) throw new Error("The legacy tier export must be a JSON array");
  const seen = new Set<string>();
  const result: LegacyTierExport = { accounts: [], unmapped: 0 };
  rows.forEach((row: unknown, index) => {
    if (!isRecord(row)) throw new Error(`Row ${index} of the legacy tier export is not an object`);
    const { actorId, userPlan, transactions } = row;
    if (typeof actorId !== "string" || !actorId || actorId !== actorId.trim()) {
      result.unmapped += 1;
      return;
    }
    if (seen.has(actorId)) throw new Error(`Row ${index} of the legacy tier export repeats an actorId`);
    seen.add(actorId);
    result.accounts.push({ userId: actorId, tier: readLegacyTier(userPlan, transactions) });
  });
  return result;
}

/**
 * Makes `billing_discount_tiers` match the export for every account it lists,
 * in one transaction, so a repeated run changes nothing. A listed account that
 * no longer has a discount loses its row; accounts the export does not list
 * keep theirs. A listed account that is not a user of this region's database
 * gets no row and counts as unmapped. An import that took longer than
 * `IMPORT_LIMIT_MS` is rolled back and fails with the code `IMPORT_TIMED_OUT`.
 * One that stalls after that check, before its COMMIT, is rolled back by
 * PostgreSQL after `COMMIT_WAIT_MS`. A memory database has no such limit.
 */
export async function importDiscountTiers(
  database: Adapter,
  { accounts, unmapped }: LegacyTierExport
): Promise<DiscountTierImportResult> {
  return database.transaction(async (trx) => {
    const startedAt = Date.now();
    await trx.rawSql?.execute(`SET LOCAL idle_in_transaction_session_timeout = ${COMMIT_WAIT_MS}`);
    const stored = await trx.findMany<{ userId: string; tier: number }>({ model: DISCOUNT_TIER_MODEL, where: [] });
    const current = new Map(stored.map(({ userId, tier }) => [userId, tier]));
    const users = await trx.findMany<{ id: string }>({ model: "users", where: [], select: ["id"] });
    const known = new Set(users.map(({ id }) => id));
    const added: { userId: string; tier: DiscountTier }[] = [];
    const result: DiscountTierImportResult = {
      accounts: accounts.length,
      unmapped,
      withoutDiscount: { noTier: 0, unknownTier: 0, paid: 0, unsettled: 0, unreadable: 0 },
      inserted: 0,
      updated: 0,
      removed: 0,
      unchanged: 0
    };
    for (const { userId, tier } of accounts) {
      const where = [{ field: "userId", operator: "eq" as const, value: userId }];
      const isUser = known.has(userId);
      if (!isUser) result.unmapped += 1;
      else if (!isDiscountTier(tier)) result.withoutDiscount[tier] += 1;
      if (!isUser || !isDiscountTier(tier)) {
        if (current.has(userId)) {
          await trx.delete({ model: DISCOUNT_TIER_MODEL, where });
          result.removed += 1;
        }
      } else if (!current.has(userId)) {
        added.push({ userId, tier });
      } else if (current.get(userId) === tier) {
        result.unchanged += 1;
      } else {
        await trx.update({ model: DISCOUNT_TIER_MODEL, where, data: { tier } });
        result.updated += 1;
      }
    }
    for (let start = 0; start < added.length; start += INSERT_BATCH_SIZE) {
      await trx.createMany({ model: DISCOUNT_TIER_MODEL, data: added.slice(start, start + INSERT_BATCH_SIZE) });
    }
    result.inserted = added.length;
    if (Date.now() - startedAt > IMPORT_LIMIT_MS) {
      throw Object.assign(new Error("The discount tier import took too long"), { code: "IMPORT_TIMED_OUT" });
    }
    return result;
  });
}

/** Parses the export without the parser's own message, which quotes the text around the mistake. */
function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error("The legacy tier export is not valid JSON");
  }
}

/** The discount a legacy plan record still grants, or why it grants none. */
function readLegacyTier(userPlan: unknown, transactions: unknown): DiscountTier | NoDiscountReason {
  if (!isRecord(userPlan) || typeof userPlan.plan !== "string" || !Array.isArray(transactions)) return "unreadable";
  if (userPlan.plan !== PlanType.TRIAL || PAYMENT_FIELDS.some((field) => userPlan[field] != null)) return "paid";
  if (transactions.some((transaction) => isRecord(transaction) && transaction.status === "completed")) return "paid";
  if (!transactions.every(isUnpaidTransaction)) return "unsettled";
  const { discount } = userPlan;
  if (discount === undefined || discount === null) return "noTier";
  if (!isRecord(discount)) return "unknownTier";
  const { first } = discount;
  if (first === undefined || first === null || first === 0) return "noTier";
  return isDiscountTier(first) ? first : "unknownTier";
}

/**
 * Whether a legacy transaction was certainly never paid. Only a failed Dodo
 * transaction is: `pending` also covers a payment nobody verified, and `failed`
 * an App Store purchase that expired or was refunded.
 */
function isUnpaidTransaction(transaction: unknown): boolean {
  if (!isRecord(transaction) || transaction.status !== "failed") return false;
  return transaction.provider == null || transaction.provider === PaymentProvider.SELF;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
