/**
 * Self boot-registration for the catalog site (Part 2 `boot_registration`).
 *
 * On boot the catalog site upserts its OWN registered surfaces (the framework
 * intrinsics + builtinSurfaces + its catalog surface) into the persisted catalog
 * via the store's `registerSurface`, so `list_surfaces` returns real rows for
 * `service = "surfaces"` even before any sibling has POSTed its fleet.
 *
 * Per the spec this is **fire-and-retry, never a boot gate**: the caller does
 * NOT await it; the site comes up and serves regardless of whether the catalog
 * write path is reachable. On failure it retries with backoff until success.
 * Because `registerSurface` is an idempotent upsert keyed by `(service,
 * pattern_id)`, replaying the whole fleet (after a partial success, a restart,
 * a transient outage) is safe — identical rows, only `updated_at` churns.
 */

import type { CatalogStore } from "./data.js";
import type { RegisterSurfaceArgs } from "./types.js";
import type { Logger } from "../logger.js";
import type { SurfaceMetadata, SurfaceRegistration } from "../types.js";

/**
 * Map a surface's in-memory metadata to a `register_surface` upsert payload.
 *
 * The whole `SurfaceMetadata` blob is preserved in `metadata` (description,
 * user_story, user_types, artifacts, detection_rule, standard_refs, the
 * active/declaration-only marker via `active`), matching what `catalog_schema`
 * stores. These are the site's OWN builtins — they are mounted and SERVING, so
 * they register at `exposure: 'live'`, not the store's `reserve` default.
 * `reserve` is the held-back state for genuinely-NEW surfaces that are
 * catalogued but not yet rendered (promoted later via `set_exposure`); a
 * shipped builtin is live the moment it boots. Maturity (`category`) is
 * orthogonal — a `speculative` builtin that is mounted is still `live`
 * exposure. `registered_by` records the registrant service.
 */
export function surfaceToRegisterArgs(
  reg: SurfaceRegistration,
  service: string,
): RegisterSurfaceArgs {
  const meta: SurfaceMetadata = reg.metadata;
  return {
    service,
    pattern_id: meta.pattern_id,
    category: meta.category,
    exposure: "live",
    metadata: {
      description: meta.description,
      user_story: meta.user_story,
      user_types: meta.user_types,
      artifacts: meta.artifacts,
      detection_rule: meta.detection_rule,
      ...(meta.standard_refs ? { standard_refs: meta.standard_refs } : {}),
      // Active iff the registration contributes middleware (has a mount); a
      // declaration-only surface carries metadata only.
      active: typeof reg.mount === "function",
    },
    registered_by: service,
  };
}

/** Map a whole fleet of registrations to their upsert payloads. */
export function fleetToRegisterArgs(
  regs: SurfaceRegistration[],
  service: string,
): RegisterSurfaceArgs[] {
  return regs.map((r) => surfaceToRegisterArgs(r, service));
}

export interface BootRegistrationOptions {
  /** The `service` column every row is keyed under. Default `"surfaces"`. */
  service?: string;
  logger?: Logger;
  /** Cap retry attempts (tests). Default: retry indefinitely. */
  maxAttempts?: number;
  /** First backoff delay in ms; doubles each attempt up to `maxBackoffMs`. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Injectable sleep (tests). Default: real `setTimeout`. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Upsert the site's own fleet into the catalog, retrying with backoff until
 * success (or `maxAttempts`). **Non-blocking by contract** — the caller spawns
 * this and does NOT await it; it never throws into the boot path.
 *
 * Returns the in-flight promise so a test can await completion; production code
 * fires and forgets.
 */
export async function registerSelfCatalog(
  store: CatalogStore,
  regs: SurfaceRegistration[],
  opts: BootRegistrationOptions = {},
): Promise<void> {
  const service = opts.service ?? "surfaces";
  const log = opts.logger;
  const baseBackoff = opts.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const maxBackoff = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const sleep = opts.sleep ?? realSleep;
  const payloads = fleetToRegisterArgs(regs, service);

  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      for (const args of payloads) {
        await store.registerSurface(args);
      }
      log?.info(
        { service, count: payloads.length, attempt },
        "surfaces_boot_registration_complete",
      );
      return;
    } catch (err) {
      log?.warn(
        { service, attempt, err: err instanceof Error ? err.message : String(err) },
        "surfaces_boot_registration_failed",
      );
      if (opts.maxAttempts !== undefined && attempt >= opts.maxAttempts) {
        // Give up only when a finite cap was set (tests). Production retries forever.
        return;
      }
      const delay = Math.min(baseBackoff * 2 ** (attempt - 1), maxBackoff);
      await sleep(delay);
    }
  }
}
