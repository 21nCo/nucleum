ALTER TABLE "filefn_files" ADD COLUMN "originVersionId" text;--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD COLUMN "completionClaim" text;--> statement-breakpoint
ALTER TABLE "filefn_upload_sessions" ADD COLUMN "completionPublication" json;