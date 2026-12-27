CREATE TABLE "diagnostic_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"received_at" bigint NOT NULL,
	"product" text NOT NULL,
	"environment" text NOT NULL,
	"app_version" text NOT NULL,
	"region_id" text NOT NULL,
	"report" text NOT NULL,
	"note" text,
	"account_id" text
);
--> statement-breakpoint
CREATE INDEX "diagnostic_reports_received_at_idx" ON "diagnostic_reports" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "diagnostic_reports_account_id_idx" ON "diagnostic_reports" USING btree ("account_id");