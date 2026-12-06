CREATE TABLE "dsa_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid,
	"problem_id" uuid NOT NULL,
	"actual_date" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"is_revisit" boolean DEFAULT false NOT NULL,
	"import_source" text,
	"external_ref" text,
	CONSTRAINT "dsa_attempts_outcome_check" CHECK ("dsa_attempts"."outcome" IN ('attempted', 'solved_with_help', 'solved_independently'))
);
--> statement-breakpoint
CREATE TABLE "dsa_problems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"problem_code" text NOT NULL,
	"section" text NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"source_url" text NOT NULL,
	"milestone_id" uuid,
	"flagged_for_revisit" boolean DEFAULT false NOT NULL,
	CONSTRAINT "dsa_problems_problem_code_unique" UNIQUE("problem_code")
);
--> statement-breakpoint
CREATE TABLE "dsa_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"actual_date" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_timed_set" boolean DEFAULT false NOT NULL,
	"timed_score_pct" integer,
	"note" text,
	"client_request_id" text NOT NULL,
	"input_hash" text NOT NULL,
	CONSTRAINT "dsa_sessions_client_request_id_unique" UNIQUE("client_request_id")
);
--> statement-breakpoint
CREATE TABLE "dsa_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"source_label" text NOT NULL,
	"is_fixture" boolean DEFAULT false NOT NULL,
	"start_date" date NOT NULL,
	"target_date" date NOT NULL,
	"timed_set_target_pct" integer DEFAULT 70 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dsa_sheets_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "dsa_attempts" ADD CONSTRAINT "dsa_attempts_session_id_dsa_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."dsa_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsa_attempts" ADD CONSTRAINT "dsa_attempts_problem_id_dsa_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."dsa_problems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsa_problems" ADD CONSTRAINT "dsa_problems_sheet_id_dsa_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."dsa_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsa_problems" ADD CONSTRAINT "dsa_problems_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsa_sessions" ADD CONSTRAINT "dsa_sessions_sheet_id_dsa_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."dsa_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dsa_attempts_import_dedupe_idx" ON "dsa_attempts" USING btree ("import_source","external_ref") WHERE "dsa_attempts"."import_source" IS NOT NULL AND "dsa_attempts"."external_ref" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "dsa_problems_sheet_section_pos_idx" ON "dsa_problems" USING btree ("sheet_id","section","position");