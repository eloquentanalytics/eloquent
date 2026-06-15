-- Shared-database provisioning for the Eloquent monorepo.
--
-- Model: one schema per service. A service has full read+write access to its
-- own schema, and SELECT-only access to every other schema. Cross-schema
-- WRITES are forbidden and not granted here. Cross-schema READS are open:
-- every service role reads every other schema — no curated exceptions list.
-- Rule: dev/decisions/0003-blanket-read-grants.md. Enforcement: Postgres
-- roles + grants, not app code.
--
-- Run ONCE as an admin/superuser (on DO managed PG that is `doadmin`) against
-- the `eloquent` database, passing each role's password as a psql variable:
--
--   psql "$ADMIN_URI/eloquent" \
--     -v polls_pw="'...'" -v jobs_pw="'...'" -v account_pw="'...'" \
--     -v agents_pw="'...'" -v models_pw="'...'" -v tail_pw="'...'" \
--     -v lookup_pw="'...'" -v list_pw="'...'" -v surfaces_pw="'...'" \
--     -v pools_pw="'...'" \
--     -f db/bootstrap.sql
--
-- For environments provisioned before the `eloquentcomplete` → `complete`
-- rename, first run db/rename-complete.sql once as admin. For environments
-- provisioned before the `complete` → `jobs` rename, first run
-- db/rename-complete-to-jobs.sql once as admin. This file is otherwise
-- idempotent.
--
-- Surfaces persists its catalog now (see db/surfaces-catalog.sql): the
-- cross-service surface/access_pattern/modifier/experiment registry the
-- agent-facing catalog page renders from. So `surfaces` is a full role + schema
-- here like every other service — own-schema write, SELECT on all others.

\set ON_ERROR_STOP on

-- 1. Least-privilege login roles, created once, password set every run.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'polls') THEN
    CREATE ROLE polls LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jobs') THEN
    CREATE ROLE jobs LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'account') THEN
    CREATE ROLE account LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agents') THEN
    CREATE ROLE agents LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'models') THEN
    CREATE ROLE models LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tail') THEN
    CREATE ROLE tail LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lookup') THEN
    CREATE ROLE lookup LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'list') THEN
    CREATE ROLE list LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'surfaces') THEN
    CREATE ROLE surfaces LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pools') THEN
    CREATE ROLE pools LOGIN;
  END IF;
END
$$;

ALTER ROLE polls    PASSWORD :polls_pw;
ALTER ROLE jobs     PASSWORD :jobs_pw;
ALTER ROLE account  PASSWORD :account_pw;
ALTER ROLE agents   PASSWORD :agents_pw;
ALTER ROLE models   PASSWORD :models_pw;
ALTER ROLE tail     PASSWORD :tail_pw;
ALTER ROLE lookup   PASSWORD :lookup_pw;
ALTER ROLE list     PASSWORD :list_pw;
ALTER ROLE surfaces PASSWORD :surfaces_pw;
ALTER ROLE pools    PASSWORD :pools_pw;

-- 2. Each role owns its own schema (so it can create and alter its own tables).
CREATE SCHEMA IF NOT EXISTS polls    AUTHORIZATION polls;
CREATE SCHEMA IF NOT EXISTS jobs     AUTHORIZATION jobs;
CREATE SCHEMA IF NOT EXISTS account  AUTHORIZATION account;
CREATE SCHEMA IF NOT EXISTS agents   AUTHORIZATION agents;
CREATE SCHEMA IF NOT EXISTS models   AUTHORIZATION models;
CREATE SCHEMA IF NOT EXISTS tail     AUTHORIZATION tail;
CREATE SCHEMA IF NOT EXISTS lookup   AUTHORIZATION lookup;
CREATE SCHEMA IF NOT EXISTS list     AUTHORIZATION list;
CREATE SCHEMA IF NOT EXISTS surfaces AUTHORIZATION surfaces;
CREATE SCHEMA IF NOT EXISTS pools    AUTHORIZATION pools;

-- 3. Unqualified table names resolve to the role's own schema first.
ALTER ROLE polls    SET search_path = polls, public;
ALTER ROLE jobs     SET search_path = jobs, public;
ALTER ROLE account  SET search_path = account, public;
ALTER ROLE agents   SET search_path = agents, public;
ALTER ROLE models   SET search_path = models, public;
ALTER ROLE tail     SET search_path = tail, public;
ALTER ROLE lookup   SET search_path = lookup, public;
ALTER ROLE list     SET search_path = list, public;
ALTER ROLE surfaces SET search_path = surfaces, public;
ALTER ROLE pools    SET search_path = pools, public;

-- 4. Blanket cross-schema reads (full matrix).
--
-- Rule: every service role may READ every other service's schema; writes stay
-- own-schema-only. No exceptions or curated pairs — the matrix is uniform.
-- Rule recorded in dev/decisions/0003-blanket-read-grants.md.
--
-- Implementation: for each (reader, owner) pair where reader ≠ owner, grant
--   USAGE ON SCHEMA <owner> TO <reader>
--   SELECT ON ALL TABLES IN SCHEMA <owner> TO <reader>
--   ALTER DEFAULT PRIVILEGES FOR ROLE <owner> IN SCHEMA <owner>
--     GRANT SELECT ON TABLES TO <reader>
-- The DO block below generates all 10×9 = 90 such pairs idempotently.
-- GRANT/ALTER DEFAULT PRIVILEGES are harmless on rerun (Postgres is
-- idempotent for privilege grants that already exist).
DO $$
DECLARE
  roles  text[] := ARRAY['polls','jobs','account','agents','models','tail','lookup','list','surfaces','pools'];
  reader text;
  owner  text;
BEGIN
  FOREACH owner IN ARRAY roles LOOP
    FOREACH reader IN ARRAY roles LOOP
      CONTINUE WHEN reader = owner;
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', owner, reader);
      EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I', owner, reader);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO %I',
        owner, owner, reader
      );
    END LOOP;
  END LOOP;
END
$$;

-- Write-own is implicit: each role owns its schema, every other role only ever
-- receives SELECT, so no role can INSERT/UPDATE/DELETE outside its own schema.
-- Code that attempts cross-schema writes will fail with a permission error,
-- which is the intended enforcement of the rule above.
