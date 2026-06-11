-- Shared-database provisioning for the Eloquent monorepo.
--
-- Model: one schema per service. A service has full read+write access to its
-- own schema, and SELECT-only access to every other schema. Cross-schema
-- WRITES are forbidden and not granted here. Cross-schema READS are intended
-- for explicit documented exceptions only (see "Documented exceptions" below).
-- Enforcement is Postgres roles + grants, not app code.
--
-- Run ONCE as an admin/superuser (on DO managed PG that is `doadmin`) against
-- the `eloquent` database, passing each role's password as a psql variable:
--
--   psql "$ADMIN_URI/eloquent" \
--     -v polls_pw="'...'" -v complete_pw="'...'" -v account_pw="'...'" \
--     -v agents_pw="'...'" -v models_pw="'...'" -v tail_pw="'...'" \
--     -v lookup_pw="'...'" -v list_pw="'...'" \
--     -f db/bootstrap.sql
--
-- For environments provisioned before the `eloquentcomplete` → `complete`
-- rename, first run db/rename-complete.sql once as admin; this file is
-- otherwise idempotent.
--
-- Surfaces is stateless (its catalog is code, not rows), so it gets no role or
-- schema here. Add one with the same pattern if it ever persists data.

\set ON_ERROR_STOP on

-- 1. Least-privilege login roles, created once, password set every run.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'polls') THEN
    CREATE ROLE polls LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'complete') THEN
    CREATE ROLE complete LOGIN;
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
END
$$;

ALTER ROLE polls    PASSWORD :polls_pw;
ALTER ROLE complete PASSWORD :complete_pw;
ALTER ROLE account  PASSWORD :account_pw;
ALTER ROLE agents   PASSWORD :agents_pw;
ALTER ROLE models   PASSWORD :models_pw;
ALTER ROLE tail     PASSWORD :tail_pw;
ALTER ROLE lookup   PASSWORD :lookup_pw;
ALTER ROLE list     PASSWORD :list_pw;

-- 2. Each role owns its own schema (so it can create and alter its own tables).
CREATE SCHEMA IF NOT EXISTS polls    AUTHORIZATION polls;
CREATE SCHEMA IF NOT EXISTS complete AUTHORIZATION complete;
CREATE SCHEMA IF NOT EXISTS account  AUTHORIZATION account;
CREATE SCHEMA IF NOT EXISTS agents   AUTHORIZATION agents;
CREATE SCHEMA IF NOT EXISTS models   AUTHORIZATION models;
CREATE SCHEMA IF NOT EXISTS tail     AUTHORIZATION tail;
CREATE SCHEMA IF NOT EXISTS lookup   AUTHORIZATION lookup;
CREATE SCHEMA IF NOT EXISTS list     AUTHORIZATION list;

-- 3. Unqualified table names resolve to the role's own schema first.
ALTER ROLE polls    SET search_path = polls, public;
ALTER ROLE complete SET search_path = complete, public;
ALTER ROLE account  SET search_path = account, public;
ALTER ROLE agents   SET search_path = agents, public;
ALTER ROLE models   SET search_path = models, public;
ALTER ROLE tail     SET search_path = tail, public;
ALTER ROLE lookup   SET search_path = lookup, public;
ALTER ROLE list     SET search_path = list, public;

-- 4. Documented exceptions (cross-schema reads).
--
-- The rule is: a service reads only its own schema. Any cross-schema read
-- granted below is an explicit exception that must be documented in
-- dev/DATA_MODEL.md under "Cross-schema read exceptions" with a justification.
-- Adding a new GRANT here without a corresponding documentation entry should
-- fail review. Cross-schema WRITES are never granted; services delegate
-- mutations through the owning service's HTTP API.
--
-- Current exceptions:
--   (a) `complete` reads `account.api_keys` + `account.specialists` on the
--       hot auth path (every authenticated request). HTTP delegation would
--       add a network hop to every call. See
--       lib/complete/src/auth/account-store.ts.
--   (b) `polls` reads `account.api_keys` + `account.specialists` on the
--       same hot auth path. See lib/polls/src/lib/account-reads.ts.
--   (c) `account` reads `polls` and `complete` for migration / cross-reference
--       reporting. Not a hot path.
--   (d) `agents` reads `account.api_keys` + `account.specialists` on the
--       hot auth path. See lib/agents/src/middleware/auth.ts.
--   (e) `models` reads `account.api_keys` + `account.specialists` on the
--       hot auth path. See lib/models/src/middleware/auth.ts.
--   (f) `tail` reads `account.api_keys` + `account.specialists` to resolve
--       bearer tokens that arrive on the tail streaming connection. Hot path
--       for every websocket / SSE / chunked-HTTP read. See
--       lib/tail/src/middleware/auth.ts.
--   (g) `lookup` reads `account.api_keys` + `account.specialists` on the
--       hot auth path. See lib/lookup/src/middleware/auth.ts.
--   (h) `list` reads `account.api_keys` + `account.specialists` on the
--       hot auth path. See lib/list/src/middleware/auth.ts.

-- polls reads complete
GRANT USAGE ON SCHEMA complete TO polls;
GRANT SELECT ON ALL TABLES IN SCHEMA complete TO polls;
ALTER DEFAULT PRIVILEGES FOR ROLE complete IN SCHEMA complete
  GRANT SELECT ON TABLES TO polls;

-- complete reads polls
GRANT USAGE ON SCHEMA polls TO complete;
GRANT SELECT ON ALL TABLES IN SCHEMA polls TO complete;
ALTER DEFAULT PRIVILEGES FOR ROLE polls IN SCHEMA polls
  GRANT SELECT ON TABLES TO complete;

-- polls reads account (hot auth path: API key lookups) -- exception (b)
GRANT USAGE ON SCHEMA account TO polls;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO polls;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO polls;

-- complete reads account (hot auth path: API key lookups) -- exception (a)
GRANT USAGE ON SCHEMA account TO complete;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO complete;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO complete;

-- account reads polls (for migration / cross-reference) -- exception (c)
GRANT USAGE ON SCHEMA polls TO account;
GRANT SELECT ON ALL TABLES IN SCHEMA polls TO account;
ALTER DEFAULT PRIVILEGES FOR ROLE polls IN SCHEMA polls
  GRANT SELECT ON TABLES TO account;

-- account reads complete -- exception (c)
GRANT USAGE ON SCHEMA complete TO account;
GRANT SELECT ON ALL TABLES IN SCHEMA complete TO account;
ALTER DEFAULT PRIVILEGES FOR ROLE complete IN SCHEMA complete
  GRANT SELECT ON TABLES TO account;

-- agents reads account (hot auth path: API key lookups) -- exception (d)
GRANT USAGE ON SCHEMA account TO agents;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO agents;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO agents;

-- models reads account (hot auth path: API key lookups) -- exception (e)
GRANT USAGE ON SCHEMA account TO models;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO models;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO models;

-- tail reads account (hot auth path: bearer token resolution on streaming
-- connections, whitelist enforcement) -- exception (f)
GRANT USAGE ON SCHEMA account TO tail;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO tail;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO tail;

-- lookup reads account (hot auth path: API key lookups) -- exception (g)
GRANT USAGE ON SCHEMA account TO lookup;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO lookup;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO lookup;

-- list reads account (hot auth path: API key lookups) -- exception (h)
GRANT USAGE ON SCHEMA account TO list;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO list;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO list;

-- Write-own is implicit: each role owns its schema, every other role only ever
-- receives SELECT, so no role can INSERT/UPDATE/DELETE outside its own schema.
-- Code that attempts cross-schema writes will fail with a permission error,
-- which is the intended enforcement of the rule above.
