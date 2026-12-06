CREATE TABLE "weekly_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"week_start" date NOT NULL,
	"as_of_date" date NOT NULL,
	"privacy" boolean DEFAULT false NOT NULL,
	"facts_hash" text NOT NULL,
	"metrics_payload" jsonb NOT NULL,
	"prose_briefing" text,
	"prose_status" text DEFAULT 'deterministic_only' NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekly_reviews_prose_status_check" CHECK ("weekly_reviews"."prose_status" IN ('deterministic_only', 'refreshing', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "weekly_reviews_cache_key_idx" ON "weekly_reviews" USING btree ("as_of_date","privacy","facts_hash");