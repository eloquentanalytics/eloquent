/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the observation side of the surfaces registry: functions
 * that inspect registered surfaces without changing them. Hosts and
 * sibling services may import this module and call these in-process.
 *
 * Canonical implementations live in ./registry.ts; this module is the
 * stable read-side entry point (`eloquentsurfaces/read-tools`).
 */
export {
  listSurfaces,
  collectOpenApiPaths,
  collectTools,
  generateSurfacesMarkdown,
} from "./registry.js";
