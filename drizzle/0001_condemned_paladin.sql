CREATE TABLE "change_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor" text DEFAULT 'owner' NOT NULL,
	"before_payload" jsonb,
	"after_payload" jsonb,
	"reason" text,
	"proposal_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "day_capacity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"date" date NOT NULL,
	"capacity_units" numeric(4, 2) NOT NULL,
	"purpose" text DEFAULT 'study' NOT NULL,
	"consumed_as_contingency" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "day_capacity_nonneg" CHECK ("day_capacity"."capacity_units" >= 0),
	CONSTRAINT "day_capacity_purpose_check" CHECK ("day_capacity"."purpose" IN ('study', 'contingency', 'protected_revision', 'unavailable'))
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace" text NOT NULL,
	"title" text NOT NULL,
	"outcome" text NOT NULL,
	"target_date" date NOT NULL,
	"is_protected" boolean DEFAULT false NOT NULL,
	"success_criteria" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "milestone_dependencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"predecessor_id" uuid NOT NULL,
	"successor_id" uuid NOT NULL,
	CONSTRAINT "milestone_dependencies_no_self_loop" CHECK ("milestone_dependencies"."predecessor_id" <> "milestone_dependencies"."successor_id")
);
--> statement-breakpoint
CREATE TABLE "milestone_schedule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"due_date" date NOT NULL,
	"original_estimate_days" numeric(6, 2) NOT NULL,
	"remaining_estimate_days" numeric(6, 2) NOT NULL,
	"remaining_estimate_applies_at" timestamp with time zone,
	"policy" text DEFAULT 'movable' NOT NULL,
	"allocated_days" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "milestone_schedule_dates_check" CHECK ("milestone_schedule"."start_date" <= "milestone_schedule"."due_date"),
	CONSTRAINT "milestone_schedule_orig_est_pos" CHECK ("milestone_schedule"."original_estimate_days" > 0),
	CONSTRAINT "milestone_schedule_rem_est_nonneg" CHECK ("milestone_schedule"."remaining_estimate_days" >= 0),
	CONSTRAINT "milestone_schedule_policy_check" CHECK ("milestone_schedule"."policy" IN ('fixed', 'movable'))
);
--> statement-breakpoint
CREATE TABLE "milestones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"goal_id" uuid NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"completion_rule" text DEFAULT 'full_estimate' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"completed_on" date,
	"completed_units" numeric(6, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "milestones_code_unique" UNIQUE("code"),
	CONSTRAINT "milestones_status_check" CHECK ("milestones"."status" IN ('pending', 'in_progress', 'completed', 'dropped')),
	CONSTRAINT "milestones_completed_units_nonneg" CHECK ("milestones"."completed_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "plan_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_number" integer NOT NULL,
	"kind" text NOT NULL,
	"parent_version_id" uuid,
	"is_current" boolean DEFAULT false NOT NULL,
	"approval_reason" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_versions_version_number_unique" UNIQUE("version_number"),
	CONSTRAINT "plan_versions_kind_check" CHECK ("plan_versions"."kind" IN ('base', 'approved'))
);
--> statement-breakpoint
CREATE TABLE "progress_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"milestone_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actual_date" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"units_delta" numeric(6, 2) DEFAULT '0' NOT NULL,
	"remaining_estimate_override" numeric(6, 2),
	"completed" boolean DEFAULT false NOT NULL,
	"note" text,
	"client_request_id" text NOT NULL,
	"input_hash" text NOT NULL,
	CONSTRAINT "progress_entries_client_request_id_unique" UNIQUE("client_request_id"),
	CONSTRAINT "progress_entries_kind_check" CHECK ("progress_entries"."kind" IN ('work', 'completion', 'correction'))
);
--> statement-breakpoint
CREATE TABLE "schedule_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"base_plan_version_id" uuid NOT NULL,
	"fact_revision" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"preview_payload" jsonb NOT NULL,
	"applied_plan_version_id" uuid,
	"approval_idempotency_key" text,
	"approval_input_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	CONSTRAINT "schedule_proposals_approval_idempotency_key_unique" UNIQUE("approval_idempotency_key"),
	CONSTRAINT "schedule_proposals_status_check" CHECK ("schedule_proposals"."status" IN ('pending', 'applied', 'stale', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "day_capacity" ADD CONSTRAINT "day_capacity_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_dependencies" ADD CONSTRAINT "milestone_dependencies_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_dependencies" ADD CONSTRAINT "milestone_dependencies_predecessor_id_milestones_id_fk" FOREIGN KEY ("predecessor_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_dependencies" ADD CONSTRAINT "milestone_dependencies_successor_id_milestones_id_fk" FOREIGN KEY ("successor_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_schedule" ADD CONSTRAINT "milestone_schedule_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_schedule" ADD CONSTRAINT "milestone_schedule_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress_entries" ADD CONSTRAINT "progress_entries_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_proposals" ADD CONSTRAINT "schedule_proposals_base_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("base_plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_proposals" ADD CONSTRAINT "schedule_proposals_applied_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("applied_plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_events_occurred_at_idx" ON "change_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "day_capacity_version_date_idx" ON "day_capacity" USING btree ("plan_version_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "milestone_dependencies_unique_edge_idx" ON "milestone_dependencies" USING btree ("plan_version_id","predecessor_id","successor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "milestone_schedule_version_milestone_idx" ON "milestone_schedule" USING btree ("plan_version_id","milestone_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_single_current_idx" ON "plan_versions" USING btree ("is_current") WHERE "plan_versions"."is_current" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_single_base_idx" ON "plan_versions" USING btree ("kind") WHERE "plan_versions"."kind" = 'base';