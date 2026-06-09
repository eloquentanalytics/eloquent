import { listSurfaces } from "../registry.js";
import { ValidationError } from "../errors.js";
import type { ToolHandler } from "../types.js";

/**
 * get_surface — returns a single surface by pattern_id.
 * Throws ValidationError if pattern_id is missing or not found (maps to 400).
 */
export const getSurfaceHandler: ToolHandler = async (call) => {
  const args = call.args as { pattern_id?: string };
  if (!args.pattern_id) {
    throw new ValidationError("pattern_id is required");
  }
  const surface = listSurfaces().find((s) => s.pattern_id === args.pattern_id);
  if (!surface) {
    throw new ValidationError(`No surface found with pattern_id: ${args.pattern_id}`);
  }
  return surface;
};
