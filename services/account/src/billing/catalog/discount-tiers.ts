/** The first-purchase discounts Nucleum sells, in percent: 50 for early adopters and 35 for early users. */
export const DISCOUNT_TIERS = [50, 35] as const;

/** An account's first-purchase discount, in percent. */
export type DiscountTier = (typeof DISCOUNT_TIERS)[number];

/** Whether a stored or imported value is a discount Nucleum sells. */
export function isDiscountTier(value: unknown): value is DiscountTier {
  return DISCOUNT_TIERS.some((tier) => tier === value);
}

/** The `eligibility` tag of the catalog prices sold only to accounts with this discount. */
export function discountTierTag(tier: DiscountTier): `tier-${DiscountTier}` {
  return `tier-${tier}`;
}
