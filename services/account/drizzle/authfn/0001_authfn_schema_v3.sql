-- AuthFn schema v3 (authfn 0.9.0 and later): the TOTP lockout state on
-- two-factor enrollments and the OTP challenge lookup index. Both columns are
-- nullable without a default, as AuthFn declares them, so existing rows stay
-- valid; every statement is a no-op when it has already been applied. The
-- index is built first: the two metadata-only ALTER TABLE statements take
-- ACCESS EXCLUSIVE on two_factor_enrollments, held until the run commits.
CREATE INDEX IF NOT EXISTS "idx_authfn_otp_challenges_email_created_at" ON "nucleus_account_otp_challenges" USING btree ("email","created_at","id");--> statement-breakpoint
ALTER TABLE "nucleus_account_two_factor_enrollments" ADD COLUMN IF NOT EXISTS "failed_attempt_count" integer;--> statement-breakpoint
ALTER TABLE "nucleus_account_two_factor_enrollments" ADD COLUMN IF NOT EXISTS "locked_until" timestamp with time zone;
