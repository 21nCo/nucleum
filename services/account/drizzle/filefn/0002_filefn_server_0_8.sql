ALTER TABLE "filefn_files" ADD COLUMN "originVersionId" text;--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD COLUMN "admission" text;--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD COLUMN "completionClaim" text;--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD COLUMN "completionPublication" json;--> statement-breakpoint
CREATE INDEX "filefn_files_owner_list_idx" ON "filefn_files" USING btree ("ownerId","tenantId","updatedAt","fileId");--> statement-breakpoint
CREATE INDEX "filefn_files_tenant_list_idx" ON "filefn_files" USING btree ("tenantId","visibility","updatedAt","fileId");--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD CONSTRAINT "filefn_upload_sessions_idempotencyKey_unique" UNIQUE("idempotencyKey");