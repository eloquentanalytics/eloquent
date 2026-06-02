CREATE TABLE "ep_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"prompt" text NOT NULL,
	"system_prompt" text,
	"model_preset" text,
	"context_files" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ep_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"result_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"input_id" uuid NOT NULL,
	"gate_id" text NOT NULL,
	"dial_session_id" text,
	"status" text NOT NULL,
	"outcome" text NOT NULL,
	"confidence" text NOT NULL,
	"summary" text NOT NULL,
	"recommended_answer" text,
	"confidence_reason" text,
	"minority_views" jsonb,
	"notes" jsonb,
	"proposer_results" jsonb NOT NULL,
	"total_cost_usd" numeric(10, 6) DEFAULT '0' NOT NULL,
	"meter_event_identifier" text,
	"models_requested" integer NOT NULL,
	"models_succeeded" integer NOT NULL,
	"models_failed" integer DEFAULT 0 NOT NULL,
	"gather_ms" integer,
	"synthesis_ms" integer,
	"total_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ep_results_result_id_unique" UNIQUE("result_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth0_user_id" text NOT NULL,
	"email" text NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_auth0_user_id_unique" UNIQUE("auth0_user_id"),
	CONSTRAINT "users_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "users_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id")
);
--> statement-breakpoint
ALTER TABLE "ep_inputs" ADD CONSTRAINT "ep_inputs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ep_results" ADD CONSTRAINT "ep_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ep_results" ADD CONSTRAINT "ep_results_input_id_ep_inputs_id_fk" FOREIGN KEY ("input_id") REFERENCES "public"."ep_inputs"("id") ON DELETE no action ON UPDATE no action;