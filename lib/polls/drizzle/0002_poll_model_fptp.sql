-- Migration: Convert from consensus engine to poll model (FPTP)
-- This is a DESTRUCTIVE migration: all existing poll data will be deleted.

-- Clear existing data (order matters for foreign keys)
DELETE FROM "ep_results";
DELETE FROM "ep_inputs";

-- ep_inputs: remove old columns, add new ones
ALTER TABLE "ep_inputs" DROP COLUMN IF EXISTS "system_prompt";
ALTER TABLE "ep_inputs" DROP COLUMN IF EXISTS "context_files";
ALTER TABLE "ep_inputs" ADD COLUMN "options" jsonb NOT NULL;
ALTER TABLE "ep_inputs" ADD COLUMN "poll_type" text NOT NULL DEFAULT 'fptp';

-- ep_results: remove old synthesis columns
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "outcome";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "confidence";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "summary";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "recommended_answer";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "confidence_reason";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "minority_views";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "notes";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "proposer_results";
ALTER TABLE "ep_results" DROP COLUMN IF EXISTS "synthesis_ms";

-- ep_results: add new poll columns
ALTER TABLE "ep_results" ADD COLUMN "poll_type" text NOT NULL DEFAULT 'fptp';
ALTER TABLE "ep_results" ADD COLUMN "winning_option" text;
ALTER TABLE "ep_results" ADD COLUMN "is_tie" boolean NOT NULL DEFAULT false;
ALTER TABLE "ep_results" ADD COLUMN "tally" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "ep_results" ADD COLUMN "votes" jsonb NOT NULL DEFAULT '[]'::jsonb;
