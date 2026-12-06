CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"stage" text,
	"rating" integer,
	"pinned_to_home" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_rating_check" CHECK ("people"."rating" IS NULL OR ("people"."rating" >= 1 AND "people"."rating" <= 5))
);
--> statement-breakpoint
CREATE TABLE "social_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"actual_date" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"experience" text NOT NULL,
	"private_reflection" text,
	"client_request_id" text,
	"input_hash" text,
	CONSTRAINT "social_entries_client_request_id_unique" UNIQUE("client_request_id")
);
--> statement-breakpoint
CREATE TABLE "social_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"source_entry_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"scheduled_date" date,
	"description" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_plans_kind_check" CHECK ("social_plans"."kind" IN ('idea', 'promise', 'waiting_reply', 'tentative', 'confirmed')),
	CONSTRAINT "social_plans_state_check" CHECK ("social_plans"."state" IN ('open', 'completed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "social_entries" ADD CONSTRAINT "social_entries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_plans" ADD CONSTRAINT "social_plans_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_plans" ADD CONSTRAINT "social_plans_source_entry_id_social_entries_id_fk" FOREIGN KEY ("source_entry_id") REFERENCES "public"."social_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "people_single_home_pin_idx" ON "people" USING btree ("pinned_to_home") WHERE "people"."pinned_to_home" = true;