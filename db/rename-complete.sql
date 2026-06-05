-- Rename the eloquentcomplete role and schema to `complete`.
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

COMMIT;

-- Verification queries (run interactively, not in the migration transaction):
--   SELECT rolname FROM pg_roles WHERE rolname IN ('complete', 'eloquentcomplete');
--   SELECT schema_name FROM information_schema.schemata
--     WHERE schema_name IN ('complete', 'eloquentcomplete');
--   SELECT setting FROM pg_db_role_setting s
--     JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'complete';
