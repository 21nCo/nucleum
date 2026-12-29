import { sql } from "drizzle-orm";
import { check, integer, pgTable, text } from "drizzle-orm/pg-core";

/** The table of `billingDiscountTiers`, for the statements that lock it. */
export const DISCOUNT_TIER_TABLE = "billing_discount_tiers";

/**
 * The first-purchase discount of each account that has one, in the regional
 * account database. `user_id` is the AuthFn user ID and `tier` the discount in
 * percent. An account without a row has no discount. The table is created by a
 * handwritten migration in `drizzle/billfn`, because that history's generated
 * snapshots describe only BillFn's own tables.
 */
export const billingDiscountTiers = pgTable(DISCOUNT_TIER_TABLE, {
  userId: text("user_id").primaryKey(),
  tier: integer("tier").notNull()
}, (table) => [
  check("billing_discount_tiers_tier_check", sql`${table.tier} IN (35, 50)`)
]);

/** The model name of `billingDiscountTiers` on the account database adapter. */
export const DISCOUNT_TIER_MODEL = "billingDiscountTiers";
