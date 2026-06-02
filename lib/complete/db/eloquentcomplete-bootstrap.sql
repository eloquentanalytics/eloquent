-- eloquentcomplete-bootstrap.sql
--
-- One-time provisioning for EloquentComplete's storage in the shared
-- litellm-db Postgres instance. Run ONCE as a privileged user (the litellm
-- DB owner or a superuser).
--
-- Model: one schema per service. A service may READ every schema but may only
-- WRITE its own. Enforcement is via Postgres roles + grants, not app code.
--
--   psql "$ADMIN_DATABASE_URL" -f db/eloquentcomplete-bootstrap.sql
--
-- Then put the connection string for the `eloquentcomplete` role into the
-- service's DATABASE_URL env var (see render.yaml).

-- 1. Dedicated least-privilege login role for this service.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eloquentcomplete') THEN
    CREATE ROLE eloquentcomplete LOGIN PASSWORD 'CHANGE_ME';
  END IF;
END
$$;

-- 2. This service owns its own schema (so it can create/alter its own tables).
CREATE SCHEMA IF NOT EXISTS eloquentcomplete AUTHORIZATION eloquentcomplete;

-- The application creates its own tables at startup (CREATE TABLE IF NOT
-- EXISTS eloquentcomplete.api_keys ...), so no table DDL is needed here.

-- 3. READ-ALL: let eloquentcomplete read every other service's schema.
--    Repeat this block for each existing service schema <other_schema>.
--
-- GRANT USAGE ON SCHEMA <other_schema> TO eloquentcomplete;
-- GRANT SELECT ON ALL TABLES IN SCHEMA <other_schema> TO eloquentcomplete;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA <other_schema>
--   GRANT SELECT ON TABLES TO eloquentcomplete;

-- 4. Expose eloquentcomplete's tables read-only to the other services so they
--    can share these tables. Repeat for each consuming role <other_service>.
--
-- GRANT USAGE ON SCHEMA eloquentcomplete TO <other_service>;
-- GRANT SELECT ON ALL TABLES IN SCHEMA eloquentcomplete TO <other_service>;
-- ALTER DEFAULT PRIVILEGES FOR ROLE eloquentcomplete IN SCHEMA eloquentcomplete
--   GRANT SELECT ON TABLES TO <other_service>;

-- Note: write-own is implicit because `eloquentcomplete` owns its schema and
-- the other roles only ever receive SELECT. No other role can INSERT/UPDATE/
-- DELETE in the eloquentcomplete schema.
