CREATE TABLE "hagen_memory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"content" text NOT NULL,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirmation_status" text DEFAULT 'tentative' NOT NULL,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hagen_memory_kind_check" CHECK ("hagen_memory"."kind" IN ('preference', 'observation')),
	CONSTRAINT "hagen_memory_status_check" CHECK ("hagen_memory"."confirmation_status" IN ('confirmed', 'tentative', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "hagen_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_run_id" uuid NOT NULL,
	"base_plan_version_id" uuid NOT NULL,
	"fact_revision" text NOT NULL,
	"schedule_proposal_id" uuid,
	"options" jsonb NOT NULL,
	"selected_option_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"applied_plan_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hagen_proposals_status_check" CHECK ("hagen_proposals"."status" IN ('pending', 'applied', 'superseded', 'stale', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "hagen_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger" text NOT NULL,
	"original_request" text NOT NULL,
	"prepared_request" jsonb,
	"context_refs" jsonb,
	"context_cutoff" date NOT NULL,
	"input_version" integer,
	"parent_run_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"last_step" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"repair_attempts" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"error_category" text,
	"sanitized_error" text,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"lease_token" integer DEFAULT 0 NOT NULL,
	"model" text,
	"token_usage" jsonb,
	"validated_output" jsonb,
	"client_request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hagen_runs_client_request_id_unique" UNIQUE("client_request_id"),
	CONSTRAINT "hagen_runs_status_check" CHECK ("hagen_runs"."status" IN ('queued', 'running', 'retry_wait', 'paused_credential', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "hagen_proposals" ADD CONSTRAINT "hagen_proposals_source_run_id_hagen_runs_id_fk" FOREIGN KEY ("source_run_id") REFERENCES "public"."hagen_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hagen_proposals" ADD CONSTRAINT "hagen_proposals_base_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("base_plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hagen_proposals" ADD CONSTRAINT "hagen_proposals_schedule_proposal_id_schedule_proposals_id_fk" FOREIGN KEY ("schedule_proposal_id") REFERENCES "public"."schedule_proposals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hagen_proposals" ADD CONSTRAINT "hagen_proposals_applied_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("applied_plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;