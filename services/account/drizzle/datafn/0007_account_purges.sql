CREATE TABLE "account_purges" (
	"principal_id" text PRIMARY KEY NOT NULL,
	"namespace" text NOT NULL,
	"region_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint NOT NULL,
	"last_error" text,
	"account_gone_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "account_purges_next_attempt_at_idx" ON "account_purges" USING btree ("next_attempt_at");