CREATE TABLE "billfn_billing_accounts" (
	"createdAt" text NOT NULL,
	"currency" text,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"ownerId" text NOT NULL,
	"ownerType" text NOT NULL,
	"region" text,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_billing_accounts_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_billing_events" (
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"payload" json NOT NULL,
	"type" text NOT NULL,
	CONSTRAINT "billfn_billing_events_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_checkout_sessions" (
	"billingAccountId" text NOT NULL,
	"checkoutSessionId" text NOT NULL,
	"checkoutUrl" text,
	"clientAction" json,
	"createdAt" text NOT NULL,
	"lifecycleEventIds" text,
	"metadata" json,
	"planKey" text NOT NULL,
	"priceId" text NOT NULL,
	"provider" text NOT NULL,
	"providerChargeId" text,
	"providerCheckoutId" text,
	"providerSubscriptionId" text,
	"status" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_checkout_sessions_checkoutSessionId_unique" UNIQUE("checkoutSessionId")
);
--> statement-breakpoint
CREATE TABLE "billfn_entitlement_grants" (
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"eventsPending" boolean,
	"expiresAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"operator" json,
	"planKey" text NOT NULL,
	"reason" text,
	"revokedAt" text,
	"revokedBy" json,
	"revokeReason" text,
	"startsAt" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_entitlement_grants_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_entitlement_snapshots" (
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"effectiveAt" text NOT NULL,
	"expiresAt" text,
	"features" json NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"lifecycleEventIds" text,
	"limits" json NOT NULL,
	"planKey" text NOT NULL,
	"sourceEventId" text,
	"status" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_entitlement_snapshots_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_lifecycle_events" (
	"attempts" integer NOT NULL,
	"billingAccountId" text NOT NULL,
	"claimId" text,
	"createdAt" text NOT NULL,
	"data" json NOT NULL,
	"deliveredAt" text,
	"failedAt" text,
	"id" text PRIMARY KEY NOT NULL,
	"lastError" text,
	"nextAttemptAt" text NOT NULL,
	"occurredAt" text NOT NULL,
	"status" text NOT NULL,
	"type" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_lifecycle_events_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_reconciliation_cursors" (
	"cursor" text,
	"cursorKey" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"provider" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_reconciliation_cursors_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_reconciliation_jobs" (
	"attempts" integer NOT NULL,
	"billingAccountId" text,
	"completedAt" text,
	"createdAt" text NOT NULL,
	"cursor" text,
	"error" text,
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"payload" json,
	"provider" text,
	"providerEventId" text,
	"status" text NOT NULL,
	"subscriptionId" text,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_reconciliation_jobs_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_refunds" (
	"amount" integer,
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"currency" text,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"mode" text NOT NULL,
	"operationStatus" text NOT NULL,
	"provider" text NOT NULL,
	"providerChargeId" text,
	"providerRefundId" text,
	"reason" text,
	"status" text NOT NULL,
	"subscriptionId" text,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_refunds_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_replaced_provider_references" (
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"providerReference" text NOT NULL,
	"replacedAt" text NOT NULL,
	"subscriptionId" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_replaced_provider_references_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_subscription_change_requests" (
	"billingAccountId" text NOT NULL,
	"clientAction" json,
	"createdAt" text NOT NULL,
	"currentPriceId" text NOT NULL,
	"effectiveAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"operationStatus" text NOT NULL,
	"prorationBehavior" text NOT NULL,
	"provider" text NOT NULL,
	"status" text NOT NULL,
	"subscriptionId" text NOT NULL,
	"targetPriceId" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_subscription_change_requests_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_subscriptions" (
	"autoRenew" boolean NOT NULL,
	"billingAccountId" text NOT NULL,
	"cancelAt" text,
	"canceledAt" text,
	"createdAt" text NOT NULL,
	"currentPeriodEnd" text,
	"currentPeriodStart" text,
	"id" text PRIMARY KEY NOT NULL,
	"lifecycleEventIds" text,
	"metadata" json,
	"planKey" text NOT NULL,
	"priceId" text NOT NULL,
	"provider" text NOT NULL,
	"providerChargeId" text,
	"providerCheckoutId" text,
	"providerSubscriptionId" text,
	"replacedReferencesPending" boolean,
	"status" text NOT NULL,
	"trialEnd" text,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_subscriptions_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_unlinked_webhook_events" (
	"createdAt" text NOT NULL,
	"error" text,
	"event" json NOT NULL,
	"eventType" text NOT NULL,
	"expiresAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metadataBillingAccountId" text,
	"occurredAt" text,
	"provider" text NOT NULL,
	"providerEventId" text NOT NULL,
	"providerReference" text NOT NULL,
	"providerSecondaryReference" text,
	"reason" text NOT NULL,
	"replayClaimedAt" text,
	"replayClaimId" text,
	"replayedAt" text,
	"status" text NOT NULL,
	"subscriptionId" text,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_unlinked_webhook_events_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_usage_ledger" (
	"amount" integer NOT NULL,
	"billingAccountId" text NOT NULL,
	"createdAt" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	CONSTRAINT "billfn_usage_ledger_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_usage_meters" (
	"billingAccountId" text NOT NULL,
	"current" integer NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_usage_meters_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "billfn_webhook_receipts" (
	"createdAt" text NOT NULL,
	"eventType" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"processedAt" text,
	"processingClaimedAt" text,
	"processingJobId" text,
	"provider" text NOT NULL,
	"providerEventId" text NOT NULL,
	"rawPayload" json NOT NULL,
	"signatureVerified" boolean NOT NULL,
	CONSTRAINT "billfn_webhook_receipts_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE INDEX "checkout_sessions_billing_account_idx" ON "billfn_checkout_sessions" USING btree ("billingAccountId","updatedAt");--> statement-breakpoint
CREATE INDEX "checkout_sessions_provider_charge_idx" ON "billfn_checkout_sessions" USING btree ("provider","providerChargeId");--> statement-breakpoint
CREATE INDEX "checkout_sessions_provider_checkout_idx" ON "billfn_checkout_sessions" USING btree ("provider","providerCheckoutId");--> statement-breakpoint
CREATE INDEX "checkout_sessions_provider_subscription_idx" ON "billfn_checkout_sessions" USING btree ("provider","providerSubscriptionId");--> statement-breakpoint
CREATE INDEX "entitlement_grants_billing_account_idx" ON "billfn_entitlement_grants" USING btree ("billingAccountId","createdAt");--> statement-breakpoint
CREATE INDEX "entitlement_grants_events_pending_idx" ON "billfn_entitlement_grants" USING btree ("eventsPending","updatedAt");--> statement-breakpoint
CREATE INDEX "entitlement_grants_expires_idx" ON "billfn_entitlement_grants" USING btree ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "entitlements_billing_account_idx" ON "billfn_entitlement_snapshots" USING btree ("billingAccountId");--> statement-breakpoint
CREATE INDEX "lifecycle_events_billing_account_idx" ON "billfn_lifecycle_events" USING btree ("billingAccountId","createdAt");--> statement-breakpoint
CREATE INDEX "lifecycle_events_status_next_attempt_idx" ON "billfn_lifecycle_events" USING btree ("status","nextAttemptAt");--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_cursors_provider_key_idx" ON "billfn_reconciliation_cursors" USING btree ("provider","cursorKey");--> statement-breakpoint
CREATE INDEX "reconciliation_jobs_account_idx" ON "billfn_reconciliation_jobs" USING btree ("billingAccountId","updatedAt");--> statement-breakpoint
CREATE INDEX "reconciliation_jobs_kind_status_idx" ON "billfn_reconciliation_jobs" USING btree ("kind","status","updatedAt");--> statement-breakpoint
CREATE INDEX "reconciliation_jobs_subscription_idx" ON "billfn_reconciliation_jobs" USING btree ("subscriptionId","updatedAt");--> statement-breakpoint
CREATE INDEX "refunds_provider_charge_idx" ON "billfn_refunds" USING btree ("provider","providerChargeId");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_provider_refund_idx" ON "billfn_refunds" USING btree ("provider","providerRefundId");--> statement-breakpoint
CREATE INDEX "refunds_subscription_idx" ON "billfn_refunds" USING btree ("subscriptionId","updatedAt");--> statement-breakpoint
CREATE UNIQUE INDEX "replaced_provider_references_provider_reference_idx" ON "billfn_replaced_provider_references" USING btree ("provider","providerReference");--> statement-breakpoint
CREATE INDEX "subscription_change_requests_subscription_idx" ON "billfn_subscription_change_requests" USING btree ("subscriptionId","updatedAt");--> statement-breakpoint
CREATE INDEX "subscriptions_billing_account_updated_idx" ON "billfn_subscriptions" USING btree ("billingAccountId","updatedAt");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_provider_charge_idx" ON "billfn_subscriptions" USING btree ("provider","providerChargeId");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_provider_subscription_idx" ON "billfn_subscriptions" USING btree ("provider","providerSubscriptionId");--> statement-breakpoint
CREATE INDEX "subscriptions_replaced_references_pending_idx" ON "billfn_subscriptions" USING btree ("provider","replacedReferencesPending");--> statement-breakpoint
CREATE INDEX "unlinked_webhook_events_expires_idx" ON "billfn_unlinked_webhook_events" USING btree ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "unlinked_webhook_events_provider_event_idx" ON "billfn_unlinked_webhook_events" USING btree ("provider","providerEventId");--> statement-breakpoint
CREATE INDEX "unlinked_webhook_events_provider_reference_idx" ON "billfn_unlinked_webhook_events" USING btree ("provider","providerReference","status");--> statement-breakpoint
CREATE INDEX "unlinked_webhook_events_provider_secondary_reference_idx" ON "billfn_unlinked_webhook_events" USING btree ("provider","providerSecondaryReference","status");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_meters_billing_account_resource_idx" ON "billfn_usage_meters" USING btree ("billingAccountId","resource");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_receipts_provider_event_idx" ON "billfn_webhook_receipts" USING btree ("provider","providerEventId");