/**
 * Mutate tools — state-effecting operations.
 *
 * Re-exports the mutation side of the surfaces registry: functions
 * that register, reset, or mount surfaces on a router. These change
 * process-local registry state and are intended for the hosting
 * service's own boot path, not for cross-service import-time use.
 *
 * Canonical implementations live in ./registry.ts. This module is
 * deliberately NOT exposed as a package export.
 */
export { registerSurface, resetSurfaces, mountAll } from "./registry.js";
