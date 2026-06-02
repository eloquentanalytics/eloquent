CREATE TABLE "poll_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"poll_id" text NOT NULL,
	"user_id" uuid,
	"outcome_correct" boolean,
	"confidence" numeric(3, 2),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "poll_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"question" text NOT NULL,
	"options" jsonb NOT NULL,
	"poll_type" text DEFAULT 'fptp' NOT NULL,
	"preset" text,
	"confidence_threshold" numeric(4, 3),
	"max_cost_usd" numeric(10, 2),
	"surface" text,
	"result_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ep_inputs" ADD COLUMN "surface" text;--> statement-breakpoint
ALTER TABLE "ep_results" ADD COLUMN "surface" text;--> statement-breakpoint
ALTER TABLE "ep_results" ADD COLUMN "visibility" text DEFAULT 'private' NOT NULL;--> statement-breakpoint
ALTER TABLE "poll_feedback" ADD CONSTRAINT "poll_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "poll_sessions" ADD CONSTRAINT "poll_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;