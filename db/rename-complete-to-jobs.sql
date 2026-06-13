-- Rename the `complete` role and schema to `jobs`.
--
-- Second rename in the lineage: `eloquentcomplete` → `complete` (see
-- db/rename-complete.sql, frozen history) → `jobs` (this script). The
-- `complete` name is being freed for a future synthesis-orchestrator
-- service; the inference job board it currently names moves to lib/jobs.
-- See lib/jobs/spec/RENAME.md.
--
-- Unlike the 2025 rename, the schema is NOT empty this time: the `jobs`
-- and `audit_events` tables ride along with the `ALTER SCHEMA` rename.
-- That rename is metadata-only (it rewrites the catalog entry, not the
-- table data) and is safe. The role's password survives a role rename,
-- so no credential changes here.
--
-- Run ONCE as an admin/superuser against the eloquent database. Idempotent:
-- if the rename has already happened, the script is a no-op.
--
--   psql "$ADMIN_URI/eloquent" -f db/rename-complete-to-jobs.sql
--
-- After running, update DATABASE_URL on the jobs service to use user=jobs
-- (the role keeps its existing password through the rename; rotate
-- separately if desired). Then re-run db/bootstrap.sql with -v jobs_pw=…
-- to reassert grants under the new name.

\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
  -- Guard each rename so a partially-applied or already-complete state is
  -- a clean no-op. The `jobs` target must not already exist as a distinct
  -- object, which it won't once the `complete` source has been renamed.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'complete')
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jobs') THEN
    ALTER ROLE complete RENAME TO jobs;
  END IF;

  IF EXISTS (
       SELECT 1 FROM information_schema.schemata WHERE schema_name = 'complete'
     )
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.schemata WHERE schema_name = 'jobs'
     ) THEN
    ALTER SCHEMA complete RENAME TO jobs;
  END IF;
END
$$;

-- search_path is per-role; reassert it under the new name so the role
-- continues to resolve unqualified table names to its own schema first.
-- Guarded on the role existing so the script does not error in an
-- environment that never provisioned the role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jobs') THEN
    ALTER ROLE jobs SET search_path = jobs, public;
  END IF;
END
$$;

COMMIT;

-- Verification queries (run interactively, not in the migration transaction):
--   SELECT rolname FROM pg_roles WHERE rolname IN ('jobs', 'complete');
--   SELECT schema_name FROM information_schema.schemata
--     WHERE schema_name IN ('jobs', 'complete');
--   SELECT setting FROM pg_db_role_setting s
--     JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'jobs';
--   SELECT count(*) FROM jobs.jobs;   -- matches the pre-rename complete.jobs count
