import { listSurfaces } from "eloquentsurfaces";
import type { ToolHandler } from "eloquentsurfaces";

/**
 * list_surfaces — returns the full surface catalog from the registry.
 * Accepts an optional `{ category }` arg to filter by standard/emerging/speculative.
 */
export const listSurfacesHandler: ToolHandler = async (call) => {
  const args = call.args as { category?: string };
  const surfaces = listSurfaces();
  if (args.category) {
    return surfaces.filter((s) => s.category === args.category);
  }
  return surfaces;
};
