-- Surfaces catalog — the persisted, queryable registry that the agent-facing
-- catalog page and the discovery tools render from.
--
-- Surfaces was stateless (catalog == code). This file makes it stateful: the
-- `surfaces` schema (provisioned as the 9th role/schema in db/bootstrap.sql)
-- holds the cross-service catalog at a finer grain than the old flat
-- `surfaces.catalog` sketch.
--
-- Four axes, four tables:
--   surface         — the umbrella capability; the unit of PRESENTATION.
--   access_pattern   — a differentiable request signature within a surface; the
--                      unit of MEASUREMENT (1:1 with surface_activation.access_pattern).
--   modifier         — a cross-cutting aspect that rides on many surfaces
--                      (content negotiation, dry-run, cost headers).
--   experiment       — a cohort-gated trial; the home for distinctions that
--                      cannot be told apart by passive tracking.
--
-- Two INDEPENDENT lifecycle axes, deliberately not conflated:
--   category (maturity): standard | emerging | speculative  — how settled the standard is.
--   exposure (deployment): reserve | experiment | live | deprecated — whether/where it is served.
-- A speculative pattern can be live; a standard one can sit in reserve.
--
-- Write model: only the `surfaces` role writes here, via the internal-gated
-- mutate tools over HTTP (register/update/deprecate). Every other service role
-- holds SELECT only (blanket read matrix in bootstrap.sql). No cross-schema
-- writes, same isolation invariant as every other schema.
--
-- Run AFTER db/bootstrap.sql (which creates the role, schema, search_path, and
-- the default-privilege SELECT grants this file's new tables inherit). Idempotent.
-- Locally:
--   PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH" \
--   psql -U philipodonnell dial -f db/surfaces-catalog.sql

\set ON_ERROR_STOP on

-- Own everything as the surfaces role so the tables land in its schema with the
-- right owner and inherit the reader default-privileges set by bootstrap.sql.
SET ROLE surfaces;

-- Deployment-state enum (shared by surface, access_pattern, modifier).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'exposure' AND n.nspname = 'surfaces'
  ) THEN
    CREATE TYPE surfaces.exposure AS ENUM ('reserve', 'experiment', 'live', 'deprecated');
  END IF;
END
$$;

-- 1. surface — the umbrella capability, one row per (service, pattern_id).
--    The unit an agent READS about. `category` is maturity; `exposure` is the
--    deployment gate. `metadata` carries the full SurfaceMetadata blob
--    (description, user_story, user_types, when_to_use, artifacts,
--    detection_rule, standard_refs, the active/declaration-only marker, and any
--    tools[]/openapi the registrant sent).
CREATE TABLE IF NOT EXISTS surfaces.surface (
  service        text        NOT NULL,
  pattern_id     text        NOT NULL,
  category       text        NOT NULL DEFAULT 'speculative'
                   CHECK (category IN ('standard', 'emerging', 'speculative')),
  exposure       surfaces.exposure NOT NULL DEFAULT 'reserve',
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  registered_at  timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  exposure_since timestamptz NOT NULL DEFAULT now(),
  registered_by  text,
  PRIMARY KEY (service, pattern_id)
);

CREATE INDEX IF NOT EXISTS surface_category_idx ON surfaces.surface (category);
CREATE INDEX IF NOT EXISTS surface_exposure_idx ON surfaces.surface (exposure);
-- The hot read: "what do I render for a normal visitor" = live rows only.
CREATE INDEX IF NOT EXISTS surface_live_idx
  ON surfaces.surface (service) WHERE exposure = 'live';

-- 2. access_pattern — a differentiable request signature within a surface.
--    The TRACKED unit. `tag` is the value stamped into
--    surface_activation.access_pattern (the ?via=… param or X-Eloquent-Access-
--    Pattern header the affordance carries), which is what makes two affordances
--    that hit the same endpoint separable in telemetry. `detection_rule` is the
--    observable signature (path / method / header / tag). Can be gated at this
--    grain too, and linked to a running experiment.
CREATE TABLE IF NOT EXISTS surfaces.access_pattern (
  service        text        NOT NULL,
  pattern_id     text        NOT NULL,
  access_key     text        NOT NULL,
  detection_rule text        NOT NULL,
  tag            text,
  exposure       surfaces.exposure NOT NULL DEFAULT 'reserve',
  experiment_id  text,
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  registered_at  timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service, pattern_id, access_key),
  FOREIGN KEY (service, pattern_id)
    REFERENCES surfaces.surface (service, pattern_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS access_pattern_surface_idx
  ON surfaces.access_pattern (service, pattern_id);
CREATE INDEX IF NOT EXISTS access_pattern_exposure_idx
  ON surfaces.access_pattern (exposure);
CREATE INDEX IF NOT EXISTS access_pattern_experiment_idx
  ON surfaces.access_pattern (experiment_id) WHERE experiment_id IS NOT NULL;

-- 3. modifier — a cross-cutting aspect that applies across many surfaces.
--    Stated ONCE on the page, never per surface. `applies_to` is the JSON value
--    "all" or an array of pattern_ids. Markdown / JSON content negotiation,
--    dry-run, and cost headers live here — they are not surfaces of their own.
CREATE TABLE IF NOT EXISTS surfaces.modifier (
  service        text        NOT NULL,
  modifier_id    text        NOT NULL,
  description    text        NOT NULL,
  applies_to     jsonb       NOT NULL DEFAULT '"all"'::jsonb,
  detection_rule text        NOT NULL,
  exposure       surfaces.exposure NOT NULL DEFAULT 'reserve',
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  registered_at  timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service, modifier_id)
);

CREATE INDEX IF NOT EXISTS modifier_exposure_idx ON surfaces.modifier (exposure);

-- 4. experiment — a cohort-gated trial. The home for distinctions that passive
--    tracking cannot separate (annotated-vs-plain forms, header-vs-footer nav,
--    REST-vs-MCP transport). `cohort_rule` assigns a visitor to a bucket off the
--    visitor_fingerprint telemetry already computes (no account coupling).
--    `variants` enumerates the arms. A concluded experiment carries the
--    promote/retire `decision` that drives the access_pattern exposure change.
CREATE TABLE IF NOT EXISTS surfaces.experiment (
  id            text        PRIMARY KEY,
  service       text,
  hypothesis    text        NOT NULL,
  cohort_rule   jsonb       NOT NULL,
  variants      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  status        text        NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'running', 'concluded')),
  decision      text        CHECK (decision IN ('promote', 'retire')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  concluded_at  timestamptz
);

CREATE INDEX IF NOT EXISTS experiment_status_idx ON surfaces.experiment (status);

-- access_pattern.experiment_id references experiment(id). Modeled as a soft
-- reference (no FK) so an access pattern can name an experiment that is drafted
-- in a later migration, and so deleting a concluded experiment never cascades
-- into the live catalog. Integrity is enforced by the mutate tools.

RESET ROLE;
