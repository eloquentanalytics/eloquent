/**
 * One shared pino logger for the entire polls service.
 *
 * Stdout-only — routed to journald via the Docker journald log driver (see
 * ENVIRONMENT.md). There is no remote log shipping (no Axiom, no Datadog).
 *
 * Both `index.ts` (process entrypoint, signal handlers) and `app.ts` (Hono
 * middleware) consume this same instance so `http_request`, `surface_activation`,
 * and any per-route domain logs share the same destination and base fields.
 *
 * `setDefaultSinkLogger(log)` is invoked from `index.ts` after this module is
 * imported, so surfaces' default telemetry sink routes through pino too.
 */
import { createLogger } from "eloquentsurfaces";

export const log = createLogger({ service: "polls" });
