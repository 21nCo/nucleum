CREATE TABLE "__datafn_commit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace" text,
	"namespace_key" text,
	"type" text,
	"resource" text,
	"record_id" text,
	"payload" text,
	"event_seal" text,
	"state" text,
	"decision" text,
	"decision_seal" text,
	"generation" integer,
	"fence_token" text,
	"attempts" integer,
	"next_attempt_at" text,
	"last_error" text,
	"created_at" text,
	"updated_at" text
);
--> statement-breakpoint
CREATE TABLE "__datafn_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace" text,
	"resource" text,
	"record_id" text,
	"rev" integer,
	"deleted" integer,
	"updated_at" text
);
--> statement-breakpoint
ALTER TABLE "__datafn_changes" ADD COLUMN "rev" integer;--> statement-breakpoint
ALTER TABLE "__datafn_changes" ADD COLUMN "rev_certified" integer;--> statement-breakpoint
ALTER TABLE "__datafn_permissions_global" ADD COLUMN "grant_identity" text;--> statement-breakpoint
ALTER TABLE "__datafn_permissions_global" ADD COLUMN "grant_incarnation" text;