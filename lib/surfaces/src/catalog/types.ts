/**
 * Row + result shapes for the persisted surfaces catalog (Part 2 catalog_site).
 *
 * These mirror the DDL in db/surfaces-catalog.sql exactly (column names,
 * the `exposure` enum, the soft experiment reference). Framework-neutral: no
 * runtime, no framework imports.
 */

// ---------------------------------------------------------------------------
// Lifecycle axes (independent — see catalog_schema)
// ---------------------------------------------------------------------------

/** Maturity of the underlying standard. Description only. */
export type Category = "standard" | "emerging" | "speculative";

/** Deployment gate. The axis the catalog-driven page filters on. */
export type Exposure = "reserve" | "experiment" | "live" | "deprecated";

/** The four legal `exposure` enum values (db/surfaces-catalog.sql). */
export const EXPOSURES: readonly Exposure[] = ["reserve", "experiment", "live", "deprecated"];

// ---------------------------------------------------------------------------
// Cohort rule (experiment.cohort_rule jsonb)
// ---------------------------------------------------------------------------

/**
 * Assigns a visitor to a bucket off the `visitor_fingerprint` telemetry already
 * computes (no account coupling). The only shape v1 understands is
 * `{ by: "fingerprint", mod, bucket }`: a visitor is in-cohort iff
 * `hash(fingerprint) % mod === bucket`. Other shapes fail closed.
 */
export interface FingerprintCohortRule {
  by: "fingerprint";
  mod: number;
  bucket: number;
}

export type CohortRule = FingerprintCohortRule | Record<string, unknown>;

// ---------------------------------------------------------------------------
// Row shapes (1:1 with the tables)
// ---------------------------------------------------------------------------

/** A row of surfaces.access_pattern — the TRACKED unit (unit of measurement). */
export interface AccessPattern {
  service: string;
  pattern_id: string;
  access_key: string;
  detection_rule: string;
  tag: string | null;
  exposure: Exposure;
  experiment_id: string | null;
  metadata: Record<string, unknown>;
  registered_at?: string;
  updated_at?: string;
}

/** A row of surfaces.modifier — a cross-cutting aspect stated once. */
export interface Modifier {
  service: string;
  modifier_id: string;
  description: string;
  /** "all" or an array of pattern_ids the modifier applies to. */
  applies_to: "all" | string[];
  detection_rule: string;
  exposure: Exposure;
  metadata: Record<string, unknown>;
  registered_at?: string;
  updated_at?: string;
}

/** A row of surfaces.experiment — a cohort-gated trial. */
export interface Experiment {
  id: string;
  service: string | null;
  hypothesis: string;
  cohort_rule: CohortRule;
  variants: unknown[];
  status: "draft" | "running" | "concluded";
  decision: "promote" | "retire" | null;
  started_at?: string;
  concluded_at?: string | null;
}

/**
 * A row of surfaces.surface (the umbrella capability — unit of presentation),
 * enriched by the read tools with its nested `access_patterns[]` and the
 * `modifiers[]` that apply to it.
 */
export interface CatalogSurface {
  service: string;
  pattern_id: string;
  category: Category;
  exposure: Exposure;
  metadata: Record<string, unknown>;
  registered_at?: string;
  updated_at?: string;
  exposure_since?: string;
  registered_by?: string | null;
  access_patterns: AccessPattern[];
  modifiers: Modifier[];
}

// ---------------------------------------------------------------------------
// Read/mutate tool argument shapes (catalog_tools)
// ---------------------------------------------------------------------------

/** The exposure selector accepted by the read filters: a concrete value or "all". */
export type ExposureFilter = Exposure | "all";

export interface ListSurfacesArgs {
  service?: string;
  category?: Category;
  /** Defaults to the live ∪ matching-cohort-experiment filter. "all" returns everything. */
  exposure?: ExposureFilter;
  /** Visitor fingerprint; gates experiment access patterns into the result. */
  fingerprint?: string;
}

export interface GetSurfaceArgs {
  pattern_id: string;
  service?: string;
}

export interface ListModifiersArgs {
  /** Defaults to "live". "all" returns every modifier. */
  exposure?: ExposureFilter;
}

export interface RegisterSurfaceArgs {
  service: string;
  pattern_id: string;
  category: Category;
  /** Defaults to "reserve" on first insert; a re-register preserves the current value. */
  exposure?: Exposure;
  metadata?: Record<string, unknown>;
  registered_by?: string | null;
}

export interface RegisterAccessPatternArgs {
  service: string;
  pattern_id: string;
  access_key: string;
  detection_rule: string;
  tag?: string | null;
  exposure?: Exposure;
  experiment_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RegisterModifierArgs {
  service: string;
  modifier_id: string;
  description: string;
  applies_to?: "all" | string[];
  detection_rule: string;
  exposure?: Exposure;
  metadata?: Record<string, unknown>;
}

export interface SetExposureArgs {
  service: string;
  pattern_id: string;
  /** When present, transitions the access pattern; otherwise the surface. */
  access_key?: string;
  exposure: Exposure;
}

export interface UpdateSurfaceArgs {
  service: string;
  pattern_id: string;
  patch: {
    category?: Category;
    metadata?: Record<string, unknown>;
  };
}

export interface UpsertExperimentArgs {
  id: string;
  service?: string | null;
  hypothesis: string;
  cohort_rule: CohortRule;
  variants?: unknown[];
  status?: "draft" | "running" | "concluded";
  decision?: "promote" | "retire" | null;
}
