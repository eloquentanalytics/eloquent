-- Additive production provisioning for the surfaces catalog.
--
-- Adds the `surfaces` role + schema and the read-only `readonly` role to an
-- existing managed cluster WITHOUT rerunning the full db/bootstrap.sql (which
-- references `jobs`; prod may still predate the complete->jobs rename). It is
-- dynamic over whatever service schemas actually exist, so it is safe whether the
-- cluster has `complete` or `jobs`. Idempotent.
--
-- Run as the admin (doadmin) against the `eloquent` DB, then run
-- db/surfaces-catalog.sql to create the catalog tables (they inherit the default
-- SELECT privileges this file sets):
--
--   psql "$ADMIN_URI/eloquent" \
--     -v surfaces_pw="'...'" -v readonly_pw="'...'" \
--     -f db/prod-surfaces-bootstrap.sql
--   psql "$ADMIN_URI/eloquent" -f db/surfaces-catalog.sql
--
-- This file does NOT touch any other service role or schema and never runs DDL
-- against existing service data — it only CREATEs the two new roles, the
-- `surfaces` schema, and additive cross-read grants.

\set ON_ERROR_STOP on

-- 1. The two new roles (idempotent; passwords set every run).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'surfaces') THEN
    CREATE ROLE surfaces LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'readonly') THEN
    -- Read-only by construction: cannot create, cannot inherit, owns nothing.
    CREATE ROLE readonly LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;
ALTER ROLE surfaces PASSWORD :surfaces_pw;
ALTER ROLE readonly PASSWORD :readonly_pw;

-- 2. The surfaces schema, owned by the surfaces role.
CREATE SCHEMA IF NOT EXISTS surfaces AUTHORIZATION surfaces;
ALTER ROLE surfaces SET search_path = surfaces, public;

-- readonly needs USAGE on the surfaces schema to reach its tables.
GRANT USAGE ON SCHEMA surfaces TO readonly;

-- 3. Cross grants, dynamic over the service schemas that actually exist.
--    - future surfaces.* tables become SELECT-able by readonly and every service role
--    - surfaces and readonly get USAGE+SELECT on every existing service schema
--    - every service role gets USAGE on the surfaces schema (catalog is cross-service)
DO $$
DECLARE s text;
BEGIN
  EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE surfaces IN SCHEMA surfaces GRANT SELECT ON TABLES TO readonly';
  FOR s IN
    SELECT nspname
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner
    WHERE r.rolcanlogin
      AND nspname <> 'surfaces' AND nspname <> 'public'
      AND nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
  LOOP
    -- future surfaces.* tables readable by this service role
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE surfaces IN SCHEMA surfaces GRANT SELECT ON TABLES TO %I', s);
    -- this service role may read the surfaces catalog
    EXECUTE format('GRANT USAGE ON SCHEMA surfaces TO %I', s);
    -- surfaces may read this service schema (platform blanket-read convention)
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO surfaces', s);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO surfaces', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO surfaces', s, s);
    -- readonly may read this service schema
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO readonly', s);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO readonly', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO readonly', s, s);
  END LOOP;
END
$$;
