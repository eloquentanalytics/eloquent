/**
 * Postgres-backed data layer for the persisted surfaces catalog (Part 2
 * catalog_site). Implements the catalog_tools semantics over a small `Sql`
 * tagged-template adapter — the same structural shape the auth validator uses,
 * so both the real postgres.js client and the offline fake satisfy it and the
 * tests stay live-DB-free.
 *
 * The SQL targets the `surfaces.*` tables defined in db/surfaces-catalog.sql
 * (real column names, the `exposure` enum, the soft experiment reference).
 *
 * Read filter (default): a surface's access patterns are reduced to
 * `live ∪ (experiment patterns whose experiment.cohort_rule matches the
 * visitor fingerprint)`; `reserve` (and `deprecated`) are excluded unless the
 * caller passes `exposure: 'all'`. Exposure + cohort reduction happens in
 * application code so the gate is one well-tested code path rather than a fan of
 * SQL branches.
 */

import { ValidationError } from "../errors.js";
import { matchesCohort } from "./cohort.js";
import {
  EXPOSURES,
  type AccessPattern,
  type CatalogSurface,
  type CohortRule,
  type Exposure,
  type GetSurfaceArgs,
  type ListModifiersArgs,
  type ListSurfacesArgs,
  type Modifier,
  type RegisterAccessPatternArgs,
  type RegisterModifierArgs,
  type RegisterSurfaceArgs,
  type SetExposureArgs,
  type UpdateSurfaceArgs,
  type UpsertExperimentArgs,
} from "./types.js";

/**
 * postgres.js-style tagged-template client. Structurally minimal so the real
 * `postgres.Sql` and the test fake both satisfy it; returns the row array.
 */
export type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<unknown[]>;

// ---------------------------------------------------------------------------
// row coercion helpers — the fake returns plain objects; the real driver
// returns jsonb already parsed and timestamps as Date|string. Be defensive.
// ---------------------------------------------------------------------------

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      /* fall through */
    }
  }
  return {};
}

function asAppliesTo(value: unknown): "all" | string[] {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      /* leave as string */
    }
  }
  if (Array.isArray(v)) return v.map(String);
  return "all";
}

function asCohortRule(value: unknown): CohortRule {
  return asObject(value) as CohortRule;
}

function toAccessPattern(row: Record<string, unknown>): AccessPattern {
  return {
    service: String(row["service"]),
    pattern_id: String(row["pattern_id"]),
    access_key: String(row["access_key"]),
    detection_rule: String(row["detection_rule"] ?? ""),
    tag: (row["tag"] as string | null) ?? null,
    exposure: row["exposure"] as Exposure,
    experiment_id: (row["experiment_id"] as string | null) ?? null,
    metadata: asObject(row["metadata"]),
    registered_at: row["registered_at"] as string | undefined,
    updated_at: row["updated_at"] as string | undefined,
  };
}

function toModifier(row: Record<string, unknown>): Modifier {
  return {
    service: String(row["service"]),
    modifier_id: String(row["modifier_id"]),
    description: String(row["description"] ?? ""),
    applies_to: asAppliesTo(row["applies_to"]),
    detection_rule: String(row["detection_rule"] ?? ""),
    exposure: row["exposure"] as Exposure,
    metadata: asObject(row["metadata"]),
    registered_at: row["registered_at"] as string | undefined,
    updated_at: row["updated_at"] as string | undefined,
  };
}

function toSurface(row: Record<string, unknown>): CatalogSurface {
  return {
    service: String(row["service"]),
    pattern_id: String(row["pattern_id"]),
    category: row["category"] as CatalogSurface["category"],
    exposure: row["exposure"] as Exposure,
    metadata: asObject(row["metadata"]),
    registered_at: row["registered_at"] as string | undefined,
    updated_at: row["updated_at"] as string | undefined,
    exposure_since: row["exposure_since"] as string | undefined,
    registered_by: (row["registered_by"] as string | null | undefined) ?? null,
    access_patterns: [],
    modifiers: [],
  };
}

function modifierApplies(mod: Modifier, patternId: string): boolean {
  if (mod.applies_to === "all") return true;
  return mod.applies_to.includes(patternId);
}

function assertExposure(value: string): asserts value is Exposure {
  if (!EXPOSURES.includes(value as Exposure)) {
    throw new ValidationError(
      `Invalid exposure "${value}" — expected one of ${EXPOSURES.join(", ")}.`,
    );
  }
}

// ---------------------------------------------------------------------------
// the store
// ---------------------------------------------------------------------------

export interface CatalogStore {
  // reads
  listSurfaces(args: ListSurfacesArgs): Promise<CatalogSurface[]>;
  getSurface(args: GetSurfaceArgs): Promise<CatalogSurface | CatalogSurface[]>;
  listModifiers(args: ListModifiersArgs): Promise<Modifier[]>;
  // mutates
  registerSurface(args: RegisterSurfaceArgs): Promise<CatalogSurface>;
  registerAccessPattern(args: RegisterAccessPatternArgs): Promise<AccessPattern>;
  registerModifier(args: RegisterModifierArgs): Promise<Modifier>;
  setExposure(args: SetExposureArgs): Promise<CatalogSurface | AccessPattern>;
  updateSurface(args: UpdateSurfaceArgs): Promise<CatalogSurface>;
  upsertExperiment(args: UpsertExperimentArgs): Promise<Record<string, unknown>>;
}

export function createCatalogStore(sql: Sql): CatalogStore {
  // -------------------------------------------------------------------------
  // shared read helpers
  // -------------------------------------------------------------------------

  /** All access pattern rows for the given (service, pattern_id) pairs. */
  async function fetchAccessPatterns(
    services: string[],
    patternIds: string[],
  ): Promise<AccessPattern[]> {
    if (patternIds.length === 0) return [];
    const rows = await sql`
      SELECT service, pattern_id, access_key, detection_rule, tag, exposure,
             experiment_id, metadata, registered_at, updated_at
      FROM surfaces.access_pattern
      WHERE service = ANY(${services}) AND pattern_id = ANY(${patternIds})
      ORDER BY service, pattern_id, access_key
    `;
    return rows.map((r) => toAccessPattern(r as Record<string, unknown>));
  }

  /** Experiments by id (for cohort gating). */
  async function fetchExperiments(ids: string[]): Promise<Map<string, CohortRule>> {
    const byId = new Map<string, CohortRule>();
    if (ids.length === 0) return byId;
    const rows = await sql`
      SELECT id, cohort_rule
      FROM surfaces.experiment
      WHERE id = ANY(${ids})
    `;
    for (const r of rows as Record<string, unknown>[]) {
      byId.set(String(r["id"]), asCohortRule(r["cohort_rule"]));
    }
    return byId;
  }

  /**
   * Whether a single `experiment`-exposure access pattern is visible to this
   * visitor: it must name an experiment whose cohort_rule matches the
   * fingerprint. A pattern with no experiment_id, an unknown experiment, or a
   * non-matching cohort fails closed.
   */
  function experimentPatternMatches(
    ap: AccessPattern,
    fingerprint: string | undefined,
    experiments: Map<string, CohortRule>,
  ): boolean {
    if (!ap.experiment_id) return false;
    const rule = experiments.get(ap.experiment_id);
    if (!rule) return false;
    return matchesCohort(rule, fingerprint);
  }

  /**
   * Reduce a surface's access patterns to the exposure/cohort gate. With
   * `exposure: 'all'` everything passes; an explicit concrete exposure keeps
   * only patterns at that exposure; otherwise (the default) live always,
   * experiment only when its experiment's cohort_rule matches the fingerprint,
   * reserve + deprecated never.
   */
  function gateAccessPatterns(
    all: AccessPattern[],
    exposure: ListSurfacesArgs["exposure"],
    fingerprint: string | undefined,
    experiments: Map<string, CohortRule>,
  ): AccessPattern[] {
    if (exposure === "all") return all;
    if (exposure) return all.filter((ap) => ap.exposure === exposure);
    return all.filter((ap) => {
      if (ap.exposure === "live") return true;
      if (ap.exposure === "experiment") {
        return experimentPatternMatches(ap, fingerprint, experiments);
      }
      // reserve, deprecated
      return false;
    });
  }

  /**
   * Whether the SURFACE ROW itself is visible under the exposure gate — the
   * fix for the latent bug where `list_surfaces` filtered the nested access
   * patterns but returned the surface row regardless. With `exposure: 'all'`
   * every row passes; an explicit concrete exposure keeps only rows at that
   * exposure; otherwise (the default) a `live` surface always shows, an
   * `experiment` surface shows only when at least one of its experiment access
   * patterns matches the visitor's cohort, and `reserve`/`deprecated` rows are
   * never returned.
   */
  function surfaceVisible(
    surface: CatalogSurface,
    own: AccessPattern[],
    exposure: ListSurfacesArgs["exposure"],
    fingerprint: string | undefined,
    experiments: Map<string, CohortRule>,
  ): boolean {
    if (exposure === "all") return true;
    if (exposure) return surface.exposure === exposure;
    if (surface.exposure === "live") return true;
    if (surface.exposure === "experiment") {
      return own.some(
        (ap) =>
          ap.exposure === "experiment" &&
          experimentPatternMatches(ap, fingerprint, experiments),
      );
    }
    // reserve, deprecated
    return false;
  }

  async function attachChildren(
    surfaces: CatalogSurface[],
    args: { exposure?: ListSurfacesArgs["exposure"]; fingerprint?: string },
  ): Promise<CatalogSurface[]> {
    if (surfaces.length === 0) return surfaces;
    const services = [...new Set(surfaces.map((s) => s.service))];
    const patternIds = [...new Set(surfaces.map((s) => s.pattern_id))];

    const accessPatterns = await fetchAccessPatterns(services, patternIds);

    // Modifiers (cross-cutting) — fetched per service, filtered by applies_to.
    const modifiers = await fetchModifierRows(services);

    // Experiments only needed for the cohort gate (default filter).
    let experiments = new Map<string, CohortRule>();
    if (args.exposure !== "all") {
      const expIds = [
        ...new Set(
          accessPatterns
            .filter((ap) => ap.exposure === "experiment" && ap.experiment_id)
            .map((ap) => ap.experiment_id as string),
        ),
      ];
      experiments = await fetchExperiments(expIds);
    }

    const visible: CatalogSurface[] = [];
    for (const s of surfaces) {
      const own = accessPatterns.filter(
        (ap) => ap.service === s.service && ap.pattern_id === s.pattern_id,
      );
      // Gate the SURFACE ROW first, against its raw (un-gated) access patterns —
      // an experiment surface is shown only when one of its experiment patterns
      // matches the visitor's cohort. Skip the row entirely when it fails.
      if (!surfaceVisible(s, own, args.exposure, args.fingerprint, experiments)) {
        continue;
      }
      s.access_patterns = gateAccessPatterns(own, args.exposure, args.fingerprint, experiments);
      s.modifiers = modifiers.filter(
        (m) => m.service === s.service && modifierApplies(m, s.pattern_id),
      );
      visible.push(s);
    }
    return visible;
  }

  async function fetchModifierRows(services: string[]): Promise<Modifier[]> {
    if (services.length === 0) return [];
    const rows = await sql`
      SELECT service, modifier_id, description, applies_to, detection_rule,
             exposure, metadata, registered_at, updated_at
      FROM surfaces.modifier
      WHERE service = ANY(${services})
      ORDER BY service, modifier_id
    `;
    return rows.map((r) => toModifier(r as Record<string, unknown>));
  }

  // -------------------------------------------------------------------------
  // reads
  // -------------------------------------------------------------------------

  async function listSurfaces(args: ListSurfacesArgs): Promise<CatalogSurface[]> {
    const { service, category } = args;
    // Branch the surfaces query by which optional filters are present so the
    // bound params land in the template (postgres.js binds template values,
    // never schema/identifier text).
    let rows: unknown[];
    if (service && category) {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        WHERE service = ${service} AND category = ${category}
        ORDER BY service, pattern_id
      `;
    } else if (service) {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        WHERE service = ${service}
        ORDER BY service, pattern_id
      `;
    } else if (category) {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        WHERE category = ${category}
        ORDER BY service, pattern_id
      `;
    } else {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        ORDER BY service, pattern_id
      `;
    }
    const surfaces = (rows as Record<string, unknown>[]).map(toSurface);
    return attachChildren(surfaces, { exposure: args.exposure, fingerprint: args.fingerprint });
  }

  async function getSurface(args: GetSurfaceArgs): Promise<CatalogSurface | CatalogSurface[]> {
    if (!args.pattern_id) {
      throw new ValidationError("pattern_id is required");
    }
    let rows: unknown[];
    if (args.service) {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        WHERE pattern_id = ${args.pattern_id} AND service = ${args.service}
        ORDER BY service
      `;
    } else {
      rows = await sql`
        SELECT service, pattern_id, category, exposure, metadata,
               registered_at, updated_at, exposure_since, registered_by
        FROM surfaces.surface
        WHERE pattern_id = ${args.pattern_id}
        ORDER BY service
      `;
    }
    const surfaces = (rows as Record<string, unknown>[]).map(toSurface);
    if (surfaces.length === 0) {
      throw new ValidationError(`No surface found with pattern_id: ${args.pattern_id}`);
    }
    // get_surface shows every exposure for the named pattern (it is the detail
    // view, not the visitor-gated index), so attach with exposure:'all'.
    await attachChildren(surfaces, { exposure: "all" });
    return surfaces.length === 1 ? surfaces[0]! : surfaces;
  }

  async function listModifiers(args: ListModifiersArgs): Promise<Modifier[]> {
    const exposure = args.exposure ?? "live";
    let rows: unknown[];
    if (exposure === "all") {
      rows = await sql`
        SELECT service, modifier_id, description, applies_to, detection_rule,
               exposure, metadata, registered_at, updated_at
        FROM surfaces.modifier
        ORDER BY service, modifier_id
      `;
    } else {
      rows = await sql`
        SELECT service, modifier_id, description, applies_to, detection_rule,
               exposure, metadata, registered_at, updated_at
        FROM surfaces.modifier
        WHERE exposure = ${exposure}
        ORDER BY service, modifier_id
      `;
    }
    return (rows as Record<string, unknown>[]).map(toModifier);
  }

  // -------------------------------------------------------------------------
  // mutates — idempotent upserts keyed as the DDL says; exposure transitions.
  // -------------------------------------------------------------------------

  async function registerSurface(args: RegisterSurfaceArgs): Promise<CatalogSurface> {
    const exposure = args.exposure ?? "reserve";
    assertExposure(exposure);
    const metadata = JSON.stringify(args.metadata ?? {});
    // Insert leg defaults exposure to 'reserve' (new capabilities land held
    // back); on conflict, exposure is preserved unless one was supplied. We
    // express "preserve current exposure on re-register" by NOT overwriting it
    // here — only category/metadata/updated_at refresh. A deliberate exposure
    // change goes through set_exposure.
    const rows = await sql`
      INSERT INTO surfaces.surface (service, pattern_id, category, exposure, metadata, registered_by)
      VALUES (${args.service}, ${args.pattern_id}, ${args.category}, ${exposure}, ${metadata}::jsonb, ${args.registered_by ?? null})
      ON CONFLICT (service, pattern_id) DO UPDATE SET
        category = EXCLUDED.category,
        metadata = EXCLUDED.metadata,
        updated_at = now()
      RETURNING service, pattern_id, category, exposure, metadata,
                registered_at, updated_at, exposure_since, registered_by
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) throw new ValidationError("register_surface failed to return a row");
    return toSurface(row);
  }

  async function registerAccessPattern(
    args: RegisterAccessPatternArgs,
  ): Promise<AccessPattern> {
    const exposure = args.exposure ?? "reserve";
    assertExposure(exposure);
    const metadata = JSON.stringify(args.metadata ?? {});
    const rows = await sql`
      INSERT INTO surfaces.access_pattern
        (service, pattern_id, access_key, detection_rule, tag, exposure, experiment_id, metadata)
      VALUES (${args.service}, ${args.pattern_id}, ${args.access_key}, ${args.detection_rule},
              ${args.tag ?? null}, ${exposure}, ${args.experiment_id ?? null}, ${metadata}::jsonb)
      ON CONFLICT (service, pattern_id, access_key) DO UPDATE SET
        detection_rule = EXCLUDED.detection_rule,
        tag = EXCLUDED.tag,
        exposure = EXCLUDED.exposure,
        experiment_id = EXCLUDED.experiment_id,
        metadata = EXCLUDED.metadata,
        updated_at = now()
      RETURNING service, pattern_id, access_key, detection_rule, tag, exposure,
                experiment_id, metadata, registered_at, updated_at
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) throw new ValidationError("register_access_pattern failed to return a row");
    return toAccessPattern(row);
  }

  async function registerModifier(args: RegisterModifierArgs): Promise<Modifier> {
    const exposure = args.exposure ?? "reserve";
    assertExposure(exposure);
    const appliesTo = JSON.stringify(args.applies_to ?? "all");
    const metadata = JSON.stringify(args.metadata ?? {});
    const rows = await sql`
      INSERT INTO surfaces.modifier
        (service, modifier_id, description, applies_to, detection_rule, exposure, metadata)
      VALUES (${args.service}, ${args.modifier_id}, ${args.description}, ${appliesTo}::jsonb,
              ${args.detection_rule}, ${exposure}, ${metadata}::jsonb)
      ON CONFLICT (service, modifier_id) DO UPDATE SET
        description = EXCLUDED.description,
        applies_to = EXCLUDED.applies_to,
        detection_rule = EXCLUDED.detection_rule,
        exposure = EXCLUDED.exposure,
        metadata = EXCLUDED.metadata,
        updated_at = now()
      RETURNING service, modifier_id, description, applies_to, detection_rule,
                exposure, metadata, registered_at, updated_at
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) throw new ValidationError("register_modifier failed to return a row");
    return toModifier(row);
  }

  async function setExposure(args: SetExposureArgs): Promise<CatalogSurface | AccessPattern> {
    assertExposure(args.exposure);
    if (args.access_key) {
      const rows = await sql`
        UPDATE surfaces.access_pattern
        SET exposure = ${args.exposure}, updated_at = now()
        WHERE service = ${args.service} AND pattern_id = ${args.pattern_id}
          AND access_key = ${args.access_key}
        RETURNING service, pattern_id, access_key, detection_rule, tag, exposure,
                  experiment_id, metadata, registered_at, updated_at
      `;
      const row = (rows as Record<string, unknown>[])[0];
      if (!row) {
        throw new ValidationError(
          `No access pattern ${args.service}/${args.pattern_id}/${args.access_key} to transition.`,
        );
      }
      return toAccessPattern(row);
    }
    const rows = await sql`
      UPDATE surfaces.surface
      SET exposure = ${args.exposure}, exposure_since = now(), updated_at = now()
      WHERE service = ${args.service} AND pattern_id = ${args.pattern_id}
      RETURNING service, pattern_id, category, exposure, metadata,
                registered_at, updated_at, exposure_since, registered_by
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) {
      throw new ValidationError(
        `No surface ${args.service}/${args.pattern_id} to transition.`,
      );
    }
    return toSurface(row);
  }

  async function updateSurface(args: UpdateSurfaceArgs): Promise<CatalogSurface> {
    const category = args.patch.category ?? null;
    const metadata = args.patch.metadata !== undefined ? JSON.stringify(args.patch.metadata) : null;
    // COALESCE keeps the existing value when a patch field is omitted.
    const rows = await sql`
      UPDATE surfaces.surface
      SET category = COALESCE(${category}, category),
          metadata = COALESCE(${metadata}::jsonb, metadata),
          updated_at = now()
      WHERE service = ${args.service} AND pattern_id = ${args.pattern_id}
      RETURNING service, pattern_id, category, exposure, metadata,
                registered_at, updated_at, exposure_since, registered_by
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) {
      throw new ValidationError(`No surface ${args.service}/${args.pattern_id} to update.`);
    }
    return toSurface(row);
  }

  async function upsertExperiment(
    args: UpsertExperimentArgs,
  ): Promise<Record<string, unknown>> {
    const cohortRule = JSON.stringify(args.cohort_rule ?? {});
    const variants = JSON.stringify(args.variants ?? []);
    const status = args.status ?? "draft";
    const rows = await sql`
      INSERT INTO surfaces.experiment (id, service, hypothesis, cohort_rule, variants, status, decision)
      VALUES (${args.id}, ${args.service ?? null}, ${args.hypothesis}, ${cohortRule}::jsonb,
              ${variants}::jsonb, ${status}, ${args.decision ?? null})
      ON CONFLICT (id) DO UPDATE SET
        service = EXCLUDED.service,
        hypothesis = EXCLUDED.hypothesis,
        cohort_rule = EXCLUDED.cohort_rule,
        variants = EXCLUDED.variants,
        status = EXCLUDED.status,
        decision = EXCLUDED.decision,
        concluded_at = CASE WHEN EXCLUDED.status = 'concluded' THEN now() ELSE surfaces.experiment.concluded_at END
      RETURNING id, service, hypothesis, cohort_rule, variants, status, decision,
                started_at, concluded_at
    `;
    const row = (rows as Record<string, unknown>[])[0];
    if (!row) throw new ValidationError("upsert_experiment failed to return a row");
    return row;
  }

  return {
    listSurfaces,
    getSurface,
    listModifiers,
    registerSurface,
    registerAccessPattern,
    registerModifier,
    setExposure,
    updateSurface,
    upsertExperiment,
  };
}
