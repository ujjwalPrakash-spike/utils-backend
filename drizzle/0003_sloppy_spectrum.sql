CREATE TABLE "assessment_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"goal_id" uuid,
	"exam" text NOT NULL,
	"paper" text NOT NULL,
	"actual_date" date NOT NULL,
	"timed" boolean DEFAULT true NOT NULL,
	"score" numeric(6, 2) NOT NULL,
	"maximum" numeric(6, 2) NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_results_exam_check" CHECK ("assessment_results"."exam" IN ('ssc_je', 'gate_psu', 'ese')),
	CONSTRAINT "assessment_results_max_pos" CHECK ("assessment_results"."maximum" > 0),
	CONSTRAINT "assessment_results_score_range" CHECK ("assessment_results"."score" >= 0 AND "assessment_results"."score" <= "assessment_results"."maximum")
);
--> statement-breakpoint
CREATE TABLE "ce_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chapter_id" uuid NOT NULL,
	"milestone_id" uuid,
	"pass_number" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"resource_name" text NOT NULL,
	"item_range" text,
	"target_count" integer NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"bookmark" text,
	"flagged_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ce_assignments_kind_check" CHECK ("ce_assignments"."kind" IN ('lectures', 'workbook', 'pyq', 'revision', 'notes')),
	CONSTRAINT "ce_assignments_target_pos" CHECK ("ce_assignments"."target_count" > 0),
	CONSTRAINT "ce_assignments_completed_nonneg" CHECK ("ce_assignments"."completed_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ce_chapters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"subject_category" text DEFAULT 'technical' NOT NULL,
	"chapter_order" integer NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"syllabus_scope" text NOT NULL,
	"source_reference" text NOT NULL,
	"is_verified_curriculum" boolean DEFAULT false NOT NULL,
	"milestone_id" uuid,
	"current_pass" integer DEFAULT 1 NOT NULL,
	"first_pass_completed_on" date,
	"manual_confidence" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ce_chapters_code_unique" UNIQUE("code"),
	CONSTRAINT "ce_chapters_category_check" CHECK ("ce_chapters"."subject_category" IN ('technical', 'static_gs', 'current_affairs')),
	CONSTRAINT "ce_chapters_confidence_check" CHECK ("ce_chapters"."manual_confidence" IS NULL OR ("ce_chapters"."manual_confidence" >= 1 AND "ce_chapters"."manual_confidence" <= 5))
);
--> statement-breakpoint
CREATE TABLE "ce_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chapter_id" uuid NOT NULL,
	"revision_number" integer DEFAULT 1 NOT NULL,
	"suggested_date" date NOT NULL,
	"approved_date" date,
	"milestone_id" uuid,
	"proposal_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"policy_basis" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ce_revisions_status_check" CHECK ("ce_revisions"."status" IN ('pending', 'approved', 'undermined', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "ce_session_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"progress_entry_id" uuid,
	"input_mode" text DEFAULT 'delta' NOT NULL,
	"quantity_delta" integer NOT NULL,
	"bookmark" text,
	"flagged_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ce_session_items_mode_check" CHECK ("ce_session_items"."input_mode" IN ('delta', 'cumulative'))
);
--> statement-breakpoint
CREATE TABLE "ce_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chapter_id" uuid NOT NULL,
	"actual_date" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"manual_confidence" integer,
	"note" text,
	"client_request_id" text NOT NULL,
	"input_hash" text NOT NULL,
	CONSTRAINT "ce_sessions_client_request_id_unique" UNIQUE("client_request_id")
);
--> statement-breakpoint
ALTER TABLE "assessment_results" ADD CONSTRAINT "assessment_results_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_assignments" ADD CONSTRAINT "ce_assignments_chapter_id_ce_chapters_id_fk" FOREIGN KEY ("chapter_id") REFERENCES "public"."ce_chapters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_assignments" ADD CONSTRAINT "ce_assignments_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_chapters" ADD CONSTRAINT "ce_chapters_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_revisions" ADD CONSTRAINT "ce_revisions_chapter_id_ce_chapters_id_fk" FOREIGN KEY ("chapter_id") REFERENCES "public"."ce_chapters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_revisions" ADD CONSTRAINT "ce_revisions_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_revisions" ADD CONSTRAINT "ce_revisions_proposal_id_schedule_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."schedule_proposals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_session_items" ADD CONSTRAINT "ce_session_items_session_id_ce_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ce_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_session_items" ADD CONSTRAINT "ce_session_items_assignment_id_ce_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."ce_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_session_items" ADD CONSTRAINT "ce_session_items_progress_entry_id_progress_entries_id_fk" FOREIGN KEY ("progress_entry_id") REFERENCES "public"."progress_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ce_sessions" ADD CONSTRAINT "ce_sessions_chapter_id_ce_chapters_id_fk" FOREIGN KEY ("chapter_id") REFERENCES "public"."ce_chapters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ce_chapters_subject_order_idx" ON "ce_chapters" USING btree ("subject","chapter_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ce_revisions_one_pending_per_chapter_idx" ON "ce_revisions" USING btree ("chapter_id") WHERE "ce_revisions"."status" = 'pending';