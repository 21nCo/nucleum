-- The tables of the AuthFn OAuth provider (@authfn/oauth-provider 0.6.0).
-- Nothing reads or writes them until the account service registers the
-- provider. The file only creates tables and their indexes, locks no existing
-- table, and every statement is a no-op when it has already been applied.
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_clients" (
	"created_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"redirect_uris" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_codes" (
	"claim_id" text,
	"client_id" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_hash" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"grant_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"redirect_uri" text NOT NULL,
	"resource" text NOT NULL,
	"scopes" json NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_consents" (
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"generation" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	"scopes" json NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_device_codes" (
	"claim_id" text,
	"client_id" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decision" text,
	"decision_claim_id" text,
	"device_code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"grant_id" text,
	"id" text PRIMARY KEY NOT NULL,
	"interval" integer NOT NULL,
	"poll_claim" text NOT NULL,
	"prune_key" text NOT NULL,
	"resource" text NOT NULL,
	"scopes" json NOT NULL,
	"user_code_hash" text NOT NULL,
	"user_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_disconnects" (
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"generation" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_document_clients" (
	"claim_id" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"redirect_uris" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_events" (
	"claim_id" text NOT NULL,
	"client_id" text NOT NULL,
	"committed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"grant_id" text,
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"resource" text NOT NULL,
	"token_kind" text,
	"user_id" text NOT NULL,
	"witness_field" text NOT NULL,
	"witness_id" text,
	"witness_model" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_grants" (
	"claim_id" text,
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"resource" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"scopes" json NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_registration_events" (
	"created_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"ip_key" text NOT NULL,
	"kind" text NOT NULL,
	"window_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_provider_tokens" (
	"claim_id" text,
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"grant_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"issuing_claim_id" text NOT NULL,
	"kind" text NOT NULL,
	"placement_retired_index_id" text,
	"resource" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"scopes" json NOT NULL,
	"source_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_codes_code_hash" ON "nucleus_account_oauth_provider_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_consents_user_id" ON "nucleus_account_oauth_provider_consents" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_device_codes_device_code_hash" ON "nucleus_account_oauth_provider_device_codes" USING btree ("device_code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_device_codes_prune_key" ON "nucleus_account_oauth_provider_device_codes" USING btree ("prune_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_device_codes_user_code_hash" ON "nucleus_account_oauth_provider_device_codes" USING btree ("user_code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_disconnects_user_id" ON "nucleus_account_oauth_provider_disconnects" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_events_user_id" ON "nucleus_account_oauth_provider_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_grants_user_id" ON "nucleus_account_oauth_provider_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_registration_events_window" ON "nucleus_account_oauth_provider_registration_events" USING btree ("kind","window_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_tokens_grant_id" ON "nucleus_account_oauth_provider_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_provider_tokens_token_hash" ON "nucleus_account_oauth_provider_tokens" USING btree ("token_hash");
