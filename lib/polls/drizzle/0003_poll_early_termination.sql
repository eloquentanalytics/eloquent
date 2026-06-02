-- Add early termination and cost control columns to ep_results
ALTER TABLE "ep_results" ADD COLUMN "models_skipped" integer NOT NULL DEFAULT 0;
ALTER TABLE "ep_results" ADD COLUMN "early_terminated" boolean NOT NULL DEFAULT false;
ALTER TABLE "ep_results" ADD COLUMN "termination_reason" text;
ALTER TABLE "ep_results" ADD COLUMN "confidence_threshold" numeric(4,3) DEFAULT '0.950';
ALTER TABLE "ep_results" ADD COLUMN "max_cost_usd" numeric(10,2) DEFAULT '1.00';

-- Add confidence_threshold and max_cost_usd to ep_inputs
ALTER TABLE "ep_inputs" ADD COLUMN "confidence_threshold" numeric(4,3);
ALTER TABLE "ep_inputs" ADD COLUMN "max_cost_usd" numeric(10,2);
