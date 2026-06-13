-- Production read-only login role — the DEFAULT prod credential.
--
-- Model: the credential a normal coder session / `.env` uses against production
-- is READ-ONLY. This file creates one login role, `readonly`, that may SELECT
-- every service schema and nothing else: no INSERT/UPDATE/DELETE, no DDL, no
-- schema ownership, no membership in any service role. Its connection string is
-- what normal sessions point at prod with — read for debugging, never mutate.
--
-- Writes and DDL against production go through a SEPARATE admin credential that
-- is kept OFF-DISK (not in the repo, not in any `.env`/`.env.local`) and is
-- supplied interactively only through the `db-changes` skill at runtime. The
-- normal coder session never holds that admin key. See
-- dev/PROD_DB_CREDENTIALS.md for the full operational model and the
-- doadmin-vs-migrator decision.
--
-- This layers a read-only *human/session* credential on top of the existing
-- write-isolation invariant (db/bootstrap.sql, decision
-- dev/decisions/0003-blanket-read-grants.md): service roles own their own
-- schema and hold SELECT-only on every other schema; `readonly` holds SELECT
-- on ALL nine schemas and owns nothing. Write isolation is unchanged — this
-- role simply cannot write anywhere.
--
-- Chicken-and-egg: creating `readonly` itself requires the admin credential
-- once (it CREATEs a role and GRANTs across schemas owned by other roles). Run
-- ONCE as the admin/superuser (on DO managed PG that is `doadmin`) against the
-- `eloquent` database, passing the read-only role's password as a psql
-- variable, exactly like db/bootstrap.sql:
--
--   psql "$ADMIN_URI/eloquent" -v readonly_pw="'...'" -f db/prod-readonly-role.sql
--
-- Run AFTER db/bootstrap.sql (the nine service roles and schemas must already
-- exist — polls, jobs, account, agents, models, tail, lookup, list, surfaces).
-- Idempotent on rerun: the role is created once, its password is set every run,
-- and GRANT / ALTER DEFAULT PRIVILEGES are harmless to repeat.

\set ON_ERROR_STOP on

-- 1. The read-only login role, created once, password set every run.
--    LOGIN only — no CREATEDB, no CREATEROLE, no SUPERUSER, no schema-owning
--    powers. Deliberately not a member of any service role, so it can never
--    inherit a service's own-schema write privileges.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'readonly') THEN
    CREATE ROLE readonly LOGIN;
  END IF;
END
$$;

ALTER ROLE readonly PASSWORD :readonly_pw;
ALTER ROLE readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

-- Resolve unqualified names against the service schemas (read-only convenience).
-- `public` stays last; `readonly` owns nothing in it.
ALTER ROLE readonly
  SET search_path = polls, jobs, account, agents, models, tail, lookup, list, surfaces, public;

-- 2. Read-only grants across every service schema.
--
-- For each owner schema:
--   GRANT USAGE ON SCHEMA <owner> TO readonly                  -- can see into it
--   GRANT SELECT ON ALL TABLES IN SCHEMA <owner> TO readonly   -- existing tables
--   ALTER DEFAULT PRIVILEGES FOR ROLE <owner> IN SCHEMA <owner>
--     GRANT SELECT ON TABLES TO readonly                        -- future tables
--
-- The ALTER DEFAULT PRIVILEGES is per OWNER ROLE (matching bootstrap.sql): each
-- schema's tables are created by its like-named owner role, so future tables
-- are auto-readable by `readonly` without a rerun. Only SELECT is ever granted
-- — never INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES — so the role is read-only
-- by construction. No GRANT on sequences, functions, or schema CREATE is issued.
DO $$
DECLARE
  owners text[] := ARRAY['polls','jobs','account','agents','models','tail','lookup','list','surfaces'];
  owner  text;
BEGIN
  FOREACH owner IN ARRAY owners LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO readonly', owner);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO readonly', owner);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO readonly',
      owner, owner
    );
  END LOOP;
END
$$;

-- Read-only is implicit and total: `readonly` owns no schema and is a member of
-- no service role, so it receives nothing but the SELECTs granted above. Any
-- INSERT/UPDATE/DELETE or DDL it attempts — in any schema — fails with a
-- permission error, which is the intended enforcement of the read-only model.
