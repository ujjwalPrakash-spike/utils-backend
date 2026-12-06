ALTER TABLE "ce_revisions" DROP CONSTRAINT "ce_revisions_status_check";--> statement-breakpoint
ALTER TABLE "ce_revisions" ADD COLUMN "completed_on" date;--> statement-breakpoint
ALTER TABLE "ce_revisions" ADD CONSTRAINT "ce_revisions_status_check" CHECK ("ce_revisions"."status" IN ('pending', 'approved', 'completed', 'undermined', 'dismissed'));