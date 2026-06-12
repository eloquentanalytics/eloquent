/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the read-side surface of the models service: the pure
 * preset/filter helpers and the route factories that register only
 * GET (observation) routes. Sibling services may import this module
 * and call the helpers in-process; DB reads against the shared
 * Postgres are SELECT-only by cross-schema grant, so the database
 * itself enforces read-only access.
 *
 * Canonical implementations live in src/lib/presets.ts and
 * src/routes/*; this module is the stable read-side entry point
 * (`eloquentmodels/read-tools`).
 */
export {
  PRESET_GROUPS,
  DEFAULT_PRESET,
  blendedPricePerMillion,
  matchesTagQuery,
  parsePresetToQuery,
  applyCriteria,
  parsePresetToCriteria,
  discoverTags,
} from "./lib/presets.js";
export type {
  Usecase,
  QualityTier,
  License,
  Modality,
  Rank,
  TagQuery,
  PresetCriteria,
  PresetGroup,
  FilterableModel,
} from "./lib/presets.js";

export { createModelRoutes } from "./routes/models.js";
export type { ModelRouteDeps } from "./routes/models.js";
export { createPresetRoutes } from "./routes/presets.js";
export type { PresetRouteDeps } from "./routes/presets.js";
