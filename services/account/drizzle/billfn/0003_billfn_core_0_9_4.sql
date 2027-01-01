CREATE TABLE "billfn_refund_ledgers" (
	"chargeTotal" integer,
	"createdAt" text NOT NULL,
	"entries" json NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"reference" text NOT NULL,
	"revision" integer NOT NULL,
	"updatedAt" text NOT NULL,
	CONSTRAINT "billfn_refund_ledgers_id_unique" UNIQUE("id")
);
--> statement-breakpoint
ALTER TABLE "billfn_reconciliation_jobs" ADD COLUMN "deferredHistoryRetry" text;--> statement-breakpoint
ALTER TABLE "billfn_refunds" ADD COLUMN "clientAction" json;--> statement-breakpoint
ALTER TABLE "billfn_refunds" ADD COLUMN "dispatchReference" text;--> statement-breakpoint
ALTER TABLE "billfn_refunds" ADD COLUMN "idempotencyKey" text;--> statement-breakpoint
ALTER TABLE "billfn_refunds" ADD COLUMN "reservationId" text;--> statement-breakpoint
CREATE INDEX "reconciliation_jobs_deferred_history_retry_idx" ON "billfn_reconciliation_jobs" USING btree ("deferredHistoryRetry","provider","status","updatedAt");