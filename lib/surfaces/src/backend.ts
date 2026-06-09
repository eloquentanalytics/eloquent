import type { Backend } from "./types.js";
import { getSurfaceHandler } from "./handlers/get_surface.js";
import { listSurfacesHandler } from "./handlers/list_surfaces.js";

/**
 * The surfaces Backend: two tools — `list_surfaces` (catalog query) and
 * `get_surface` (single surface lookup) — with their canonical descriptors.
 */
export function createSurfacesBackend(): Backend {
  return {
    handlers: {
      list_surfaces: listSurfacesHandler,
      get_surface: getSurfaceHandler,
    },
    descriptors: {
      list_surfaces: {
        name: "list_surfaces",
        description: "List all registered interaction surfaces. Optionally filter by category.",
        inputSchema: {
          type: "object",
          properties: {
            category: {
              type: "string",
              enum: ["standard", "emerging", "speculative"],
              description: "Filter surfaces by category.",
            },
          },
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      get_surface: {
        name: "get_surface",
        description: "Get detailed metadata for a single surface by its pattern_id.",
        inputSchema: {
          type: "object",
          properties: {
            pattern_id: {
              type: "string",
              description: "The pattern_id of the surface to retrieve.",
            },
          },
          required: ["pattern_id"],
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
    },
  };
}
