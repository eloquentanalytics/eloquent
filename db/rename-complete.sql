-- Rename the eloquentcomplete role and schema to `complete`.
--
-- HISTORICAL: this script renamed `eloquentcomplete` → `complete` and is
-- frozen as documented history. The subsequent `complete` → `jobs` rename
-- lives in db/rename-complete-to-jobs.sql — run that for current deploys.
--
-- Safe to run because the eloquentcomplete schema currently holds no
-- application tables (the previous eloquentcomplete.api_keys was retired
-- when lib/complete/src/auth/pg-store.ts was deleted in favor of cross-schema
-- reads from account.api_keys). See dev/DATA_MODEL.md.
--
-- Run ONCE as an admin/superuser against the eloquent database. Idempotent:
-- if the rename has already happened, the script is a no-op.
--
--   psql "$ADMIN_URI/eloquent" -f db/rename-complete.sql
--
-- After running, update DATABASE_URL on the complete service to use
-- user=complete (the role keeps its existing password through the rename;
-- rotate separately if desired).

\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eloquentcomplete') THEN
    ALTER ROLE eloquentcomplete RENAME TO complete;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.schemata WHERE schema_name = 'eloquentcomplete'
  ) THEN
    ALTER SCHEMA eloquentcomplete RENAME TO complete;
  END IF;
END
$$;

-- search_path is per-role; reassert it under the new name so the role
-- continues to resolve unqualified table names to its own schema first.
ALTER ROLE complete SET search_path = complete, public;

-- Backfill the cross-schema read exception for environments that were
-- provisioned before db/bootstrap.sql existed (the pre-rename
-- `eloquentcomplete` role had no grants on `account`, so the hot auth-path
-- `SELECT FROM account.api_keys` failed with `permission denied for schema
-- account` and every issued `eqk-*` key 401ed). This mirrors the GRANTs in
-- db/bootstrap.sql §4 exception (a) and is idempotent. Guarded so that
-- environments that have not yet provisioned the `account` schema (rename
-- can legitimately run before bootstrap.sql) skip the block instead of
-- erroring. Rationale: lib/complete/spec/SPEC.md §1.2 and
-- dev/DATA_MODEL.md "Cross-schema read exceptions".
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'account')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'account') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA account TO complete';
    EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA account TO complete';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account '
         || 'GRANT SELECT ON TABLES TO complete';
  END IF;
END
$$;

COMMIT;

-- Verification queries (run interactively, not in the migration transaction):
--   SELECT rolname FROM pg_roles WHERE rolname IN ('complete', 'eloquentcomplete');
--   SELECT schema_name FROM information_schema.schemata
--     WHERE schema_name IN ('complete', 'eloquentcomplete');
--   SELECT setting FROM pg_db_role_setting s
--     JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'complete';
