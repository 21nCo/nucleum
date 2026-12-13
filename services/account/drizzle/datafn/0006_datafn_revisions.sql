CREATE TABLE IF NOT EXISTS "__datafn_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace" text,
	"resource" text,
	"record_id" text,
	"rev" integer,
	"deleted" integer,
	"updated_at" text
);
