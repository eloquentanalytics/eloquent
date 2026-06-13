/**
 * Catalog Backend — the ToolDescriptors + ToolHandlers that expose the
 * persisted catalog store as the catalog_tools fleet, wired the same way every
 * other service wires its Backend (handlers + co-located descriptors).
 *
 * Read tools (anonymous, importable in-process by a SELECT-granted sibling):
 *   list_surfaces, get_surface, list_modifiers  — readOnlyHint, closed-world.
 * Mutate tools (HTTP-only outside the container, behind the internal HMAC gate):
 *   register_surface, register_access_pattern, register_modifier, set_exposure,
 *   update_surface, upsert_experiment.
 *
 * The handlers are thin: validate/forward the ToolCall args to the store. They
 * do not touch RequestContext (the gate + telemetry live a layer up). The
 * internal-gate HTTP mounting itself is out of scope for this layer (see the
 * catalog_site wiring) — these descriptors only DECLARE the read/mutate split
 * via annotations so the mount layer can gate accordingly.
 */

import type { Backend, ToolDescriptor, ToolHandler } from "../types.js";
import type { CatalogStore } from "./data.js";
import type {
  GetSurfaceArgs,
  ListModifiersArgs,
  ListSurfacesArgs,
  RegisterAccessPatternArgs,
  RegisterModifierArgs,
  RegisterSurfaceArgs,
  SetExposureArgs,
  UpdateSurfaceArgs,
  UpsertExperimentArgs,
} from "./types.js";

export const CATALOG_READ_TOOLS = ["list_surfaces", "get_surface", "list_modifiers"] as const;

export const CATALOG_MUTATE_TOOLS = [
  "register_surface",
  "register_access_pattern",
  "register_modifier",
  "set_exposure",
  "update_surface",
  "upsert_experiment",
] as const;

const CATEGORY_ENUM = ["standard", "emerging", "speculative"];
const EXPOSURE_ENUM = ["reserve", "experiment", "live", "deprecated"];

// ---------------------------------------------------------------------------
// descriptors
// ---------------------------------------------------------------------------

const READ_ANNOTATIONS = { readOnlyHint: true, openWorldHint: false } as const;
const MUTATE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: true } as const;

const descriptors: Record<string, ToolDescriptor> = {
  list_surfaces: {
    name: "list_surfaces",
    description:
      "List registered surfaces across the platform, each with its access_patterns[] and applicable modifiers[]. Default exposure filter: live ∪ experiment patterns whose cohort matches the visitor fingerprint; reserve is hidden unless exposure:'all'.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Filter to one service." },
        category: { type: "string", enum: CATEGORY_ENUM, description: "Maturity filter." },
        exposure: {
          type: "string",
          enum: [...EXPOSURE_ENUM, "all"],
          description: "Override the default deployment filter; 'all' returns reserve too.",
        },
        fingerprint: {
          type: "string",
          description: "Visitor fingerprint; gates experiment access patterns into the result.",
        },
      },
    },
    annotations: READ_ANNOTATIONS,
  },
  get_surface: {
    name: "get_surface",
    description:
      "Get one surface by pattern_id (with its access_patterns[]). Returns an array when the pattern_id exists for multiple services and no service is given.",
    inputSchema: {
      type: "object",
      properties: {
        pattern_id: { type: "string", description: "The surface pattern_id." },
        service: { type: "string", description: "Disambiguate when the pattern_id is cross-service." },
      },
      required: ["pattern_id"],
    },
    annotations: READ_ANNOTATIONS,
  },
  list_modifiers: {
    name: "list_modifiers",
    description: "The cross-cutting modifiers, stated once on the page. Default exposure: live.",
    inputSchema: {
      type: "object",
      properties: {
        exposure: { type: "string", enum: [...EXPOSURE_ENUM, "all"] },
      },
    },
    annotations: READ_ANNOTATIONS,
  },
  register_surface: {
    name: "register_surface",
    description:
      "Upsert one surface row keyed by (service, pattern_id). exposure defaults to reserve on first insert; re-register refreshes category/metadata only.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" },
        pattern_id: { type: "string" },
        category: { type: "string", enum: CATEGORY_ENUM },
        exposure: { type: "string", enum: EXPOSURE_ENUM },
        metadata: { type: "object" },
        registered_by: { type: "string" },
      },
      required: ["service", "pattern_id", "category"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
  register_access_pattern: {
    name: "register_access_pattern",
    description: "Upsert one access_pattern row keyed by (service, pattern_id, access_key).",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" },
        pattern_id: { type: "string" },
        access_key: { type: "string" },
        detection_rule: { type: "string" },
        tag: { type: "string" },
        exposure: { type: "string", enum: EXPOSURE_ENUM },
        experiment_id: { type: "string" },
        metadata: { type: "object" },
      },
      required: ["service", "pattern_id", "access_key", "detection_rule"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
  register_modifier: {
    name: "register_modifier",
    description: "Upsert one modifier row keyed by (service, modifier_id).",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" },
        modifier_id: { type: "string" },
        description: { type: "string" },
        applies_to: { description: '"all" or an array of pattern_ids.' },
        detection_rule: { type: "string" },
        exposure: { type: "string", enum: EXPOSURE_ENUM },
        metadata: { type: "object" },
      },
      required: ["service", "modifier_id", "description", "detection_rule"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
  set_exposure: {
    name: "set_exposure",
    description:
      "Move a surface (or one access pattern) along reserve → experiment → live → deprecated; stamps exposure_since. The promote/retire lever.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" },
        pattern_id: { type: "string" },
        access_key: { type: "string", description: "Transition the access pattern instead of the surface." },
        exposure: { type: "string", enum: EXPOSURE_ENUM },
      },
      required: ["service", "pattern_id", "exposure"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
  update_surface: {
    name: "update_surface",
    description: "Partial update of a surface's metadata/category. 404 if absent.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" },
        pattern_id: { type: "string" },
        patch: {
          type: "object",
          properties: {
            category: { type: "string", enum: CATEGORY_ENUM },
            metadata: { type: "object" },
          },
        },
      },
      required: ["service", "pattern_id", "patch"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
  upsert_experiment: {
    name: "upsert_experiment",
    description:
      "Upsert an experiment (idempotent on id). Concluding one (status:concluded + decision) authorizes the matching set_exposure promote/retire.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        service: { type: "string" },
        hypothesis: { type: "string" },
        cohort_rule: { type: "object" },
        variants: { type: "array" },
        status: { type: "string", enum: ["draft", "running", "concluded"] },
        decision: { type: "string", enum: ["promote", "retire"] },
      },
      required: ["id", "hypothesis", "cohort_rule"],
    },
    annotations: MUTATE_ANNOTATIONS,
  },
};

/** The canonical catalog tool descriptors (read + mutate). */
export const catalogToolDescriptors: Record<string, ToolDescriptor> = descriptors;

// ---------------------------------------------------------------------------
// backend
// ---------------------------------------------------------------------------

/**
 * Build the catalog Backend over a store. The handlers forward their (already
 * shape-typed) ToolCall args to the store; arg validation that the store does
 * not already enforce (required keys, enum membership) surfaces as the store's
 * own ValidationError, mapped to problem+json a layer up.
 */
export function createCatalogBackend(store: CatalogStore): Backend {
  const handlers: Record<string, ToolHandler> = {
    list_surfaces: async (call) => store.listSurfaces((call.args ?? {}) as ListSurfacesArgs),
    get_surface: async (call) => store.getSurface((call.args ?? {}) as GetSurfaceArgs),
    list_modifiers: async (call) => store.listModifiers((call.args ?? {}) as ListModifiersArgs),
    register_surface: async (call) =>
      store.registerSurface(call.args as RegisterSurfaceArgs),
    register_access_pattern: async (call) =>
      store.registerAccessPattern(call.args as RegisterAccessPatternArgs),
    register_modifier: async (call) =>
      store.registerModifier(call.args as RegisterModifierArgs),
    set_exposure: async (call) => store.setExposure(call.args as SetExposureArgs),
    update_surface: async (call) => store.updateSurface(call.args as UpdateSurfaceArgs),
    upsert_experiment: async (call) =>
      store.upsertExperiment(call.args as UpsertExperimentArgs),
  };

  return { handlers, descriptors };
}
