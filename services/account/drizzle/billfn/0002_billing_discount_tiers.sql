CREATE TABLE "billing_discount_tiers" (
	"user_id" text PRIMARY KEY NOT NULL,
	"tier" integer NOT NULL,
	CONSTRAINT "billing_discount_tiers_tier_check" CHECK ("billing_discount_tiers"."tier" IN (35, 50))
);
