-- AuthFn schema v2 baseline: the tables `db:push` built from
-- src/db/generated/authfn-schema.ts before the AuthFn history existed. Every
-- statement is a no-op when its table, index or constraint already exists, so
-- the history applies to a fresh database and to one `db:push` built at v2.
-- Indexes and foreign keys are created only when the catalog lacks them:
-- CREATE INDEX IF NOT EXISTS and ADD CONSTRAINT lock the table before they find
-- the object exists, and those locks would block auth writes until commit.
CREATE TABLE IF NOT EXISTS "nucleus_account_api_keys" (
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"id" text PRIMARY KEY NOT NULL,
	"last_used_at" timestamp with time zone,
	"metadata" json,
	"name" text,
	"revoked_at" timestamp with time zone,
	"scopes" json,
	"secret_hash" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_native_handoff_codes" (
	"code_hash" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"region_id" text NOT NULL,
	"source_session_id" text NOT NULL,
	"target" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_accounts" (
	"connection_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"email" text,
	"id" text PRIMARY KEY NOT NULL,
	"profile" json,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_consents" (
	"consent_id" text NOT NULL,
	"granted_at" text NOT NULL,
	"metadata" json,
	"provider_id" text NOT NULL,
	"scope_set" json NOT NULL,
	"subject_key" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_payload" json NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "nucleus_account_oauth_consents_consent_id_unique" UNIQUE("consent_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_revocation_failures" (
	"error_code" text NOT NULL,
	"error_message" text NOT NULL,
	"failure_id" text NOT NULL,
	"metadata" json,
	"occurred_at" text NOT NULL,
	"provider_id" text NOT NULL,
	"retryable" boolean NOT NULL,
	"subject_key" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_payload" json NOT NULL,
	"token_id" text,
	"token_type_hint" text,
	CONSTRAINT "nucleus_account_oauth_revocation_failures_failure_id_unique" UNIQUE("failure_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_states" (
	"code_verifier" text,
	"consumed_at" text,
	"created_at" text NOT NULL,
	"expires_at" text NOT NULL,
	"nonce" text,
	"provider_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"requested_scopes" json NOT NULL,
	"state_id" text NOT NULL,
	"subject_key" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_payload" json NOT NULL,
	CONSTRAINT "nucleus_account_oauth_states_state_id_unique" UNIQUE("state_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_oauth_tokens" (
	"connection_id" text NOT NULL,
	"created_at" text NOT NULL,
	"encrypted_payload" text NOT NULL,
	"expires_at" text,
	"key_ref" text NOT NULL,
	"provider_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"token_id" text NOT NULL,
	"updated_at" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "nucleus_account_oauth_tokens_connection_id_unique" UNIQUE("connection_id"),
	CONSTRAINT "nucleus_account_oauth_tokens_token_id_unique" UNIQUE("token_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_otp_challenges" (
	"attempt_count" integer NOT NULL,
	"code_hash" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"delivery_metadata" json,
	"email" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_password_credentials" (
	"created_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_region_profiles" (
	"authority" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"domain" text,
	"id" text PRIMARY KEY NOT NULL,
	"region_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_sessions" (
	"created_at" timestamp with time zone NOT NULL,
	"csrf_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"last_authenticated_at" timestamp with time zone,
	"metadata" json,
	"methods" json NOT NULL,
	"revoked_at" timestamp with time zone,
	"token_hash" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_two_factor_challenges" (
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"primary_method" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_two_factor_enrollments" (
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"last_used_counter" integer,
	"secret_encrypted" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_two_factor_recovery_codes" (
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"enrollment_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_users" (
	"created_at" timestamp with time zone NOT NULL,
	"email_verified_at" timestamp with time zone,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" json,
	"primary_email" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "nucleus_account_widget_tokens" (
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"region_id" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"scopes" json NOT NULL,
	"token_hash" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."nucleus_account_oauth_accounts"'::regclass AND conname = 'nucleus_account_oauth_accounts_user_id_nucleus_account_users_id_fk') THEN
  ALTER TABLE "nucleus_account_oauth_accounts" ADD CONSTRAINT "nucleus_account_oauth_accounts_user_id_nucleus_account_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."nucleus_account_users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."nucleus_account_sessions"'::regclass AND conname = 'nucleus_account_sessions_user_id_nucleus_account_users_id_fk') THEN
  ALTER TABLE "nucleus_account_sessions" ADD CONSTRAINT "nucleus_account_sessions_user_id_nucleus_account_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."nucleus_account_users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_api_keys_secret_hash"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_api_keys_secret_hash" ON "nucleus_account_api_keys" USING btree ("secret_hash");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_api_keys_user_id_created_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_api_keys_user_id_created_at" ON "nucleus_account_api_keys" USING btree ("user_id","created_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_native_handoff_code_hash"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_native_handoff_code_hash" ON "nucleus_account_native_handoff_codes" USING btree ("code_hash");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_native_handoff_expires_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_native_handoff_expires_at" ON "nucleus_account_native_handoff_codes" USING btree ("expires_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_native_handoff_source_session_id"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_native_handoff_source_session_id" ON "nucleus_account_native_handoff_codes" USING btree ("source_session_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_oauth_accounts_connection_id"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_accounts_connection_id" ON "nucleus_account_oauth_accounts" USING btree ("connection_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_oauth_accounts_provider_account"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_oauth_accounts_provider_account" ON "nucleus_account_oauth_accounts" USING btree ("provider","provider_account_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_oauth_accounts_user_id"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_oauth_accounts_user_id" ON "nucleus_account_oauth_accounts" USING btree ("user_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_oauth_consents_provider_subject"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_oauth_consents_provider_subject" ON "nucleus_account_oauth_consents" USING btree ("provider_id","subject_key");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_oauth_revocation_failures_provider_subject"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_oauth_revocation_failures_provider_subject" ON "nucleus_account_oauth_revocation_failures" USING btree ("provider_id","subject_key");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_oauth_states_expires_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_oauth_states_expires_at" ON "nucleus_account_oauth_states" USING btree ("expires_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_oauth_tokens_connection"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_oauth_tokens_connection" ON "nucleus_account_oauth_tokens" USING btree ("connection_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_otp_challenges_email_purpose_created_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_otp_challenges_email_purpose_created_at" ON "nucleus_account_otp_challenges" USING btree ("email","purpose","created_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_otp_challenges_expires_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_otp_challenges_expires_at" ON "nucleus_account_otp_challenges" USING btree ("expires_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_password_credentials_user_id"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_password_credentials_user_id" ON "nucleus_account_password_credentials" USING btree ("user_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_region_profiles_region_id"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_region_profiles_region_id" ON "nucleus_account_region_profiles" USING btree ("region_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_region_profiles_user_id"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_region_profiles_user_id" ON "nucleus_account_region_profiles" USING btree ("user_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_sessions_expires_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_sessions_expires_at" ON "nucleus_account_sessions" USING btree ("expires_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_sessions_token_hash"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_sessions_token_hash" ON "nucleus_account_sessions" USING btree ("token_hash");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_sessions_user_id_created_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_sessions_user_id_created_at" ON "nucleus_account_sessions" USING btree ("user_id","created_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_two_factor_challenges_expires_at"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_two_factor_challenges_expires_at" ON "nucleus_account_two_factor_challenges" USING btree ("expires_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_two_factor_challenges_user_id"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_two_factor_challenges_user_id" ON "nucleus_account_two_factor_challenges" USING btree ("user_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_two_factor_enrollments_user_id"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_two_factor_enrollments_user_id" ON "nucleus_account_two_factor_enrollments" USING btree ("user_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_two_factor_recovery_codes_code_hash"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_two_factor_recovery_codes_code_hash" ON "nucleus_account_two_factor_recovery_codes" USING btree ("code_hash");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_two_factor_recovery_codes_enrollment_id"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_authfn_two_factor_recovery_codes_enrollment_id" ON "nucleus_account_two_factor_recovery_codes" USING btree ("enrollment_id");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_authfn_users_primary_email"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_authfn_users_primary_email" ON "nucleus_account_users" USING btree ("primary_email");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_nucleus_widget_tokens_hash"') IS NULL THEN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_nucleus_widget_tokens_hash" ON "nucleus_account_widget_tokens" USING btree ("token_hash");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF to_regclass('public."idx_nucleus_widget_tokens_user"') IS NULL THEN
  CREATE INDEX IF NOT EXISTS "idx_nucleus_widget_tokens_user" ON "nucleus_account_widget_tokens" USING btree ("user_id");
 END IF;
END $$;