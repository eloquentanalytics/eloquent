/**
 * Web-surface wiring for the surfaces deployable. Parallels the
 * `registerAccountWebSurfaces` pattern in lib/account/src/web/mount.ts so the
 * deployable's three-face routing lives in one place separate from the
 * library's tool-dispatch machinery.
 *
 * Two responsibilities:
 *   - resolveSurfacesDistributionDirs() — locate the prebuilt agent + human
 *     distribution directories that ship in dist/web/ next to the compiled
 *     service.js. Used by service.ts at startup.
 *   - registerSurfacesWebSurfaces(app, …) — wire the human SPA at /app/*
 *     and the static-asset mounts for /_agent and /_human. Called by
 *     createSurfacesApp after mountAll.
 *
 * The agent console (GET /) is owned by the `agent_homepage` builtin surface
 * inside mountAll — not here — because it's a traced surface that emits its
 * own activation event. Only the human shell is mounted at the app level,
 * since its `/app/*` catch-all does not pass through the surface tracer.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { mountDistributionAssets, type DistributionDirs } from "../adapters/static.js";
import type { Distributions } from "../types.js";

export function resolveSurfacesDistributionDirs(): DistributionDirs | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const agentDir = join(here, "agent");
  const humanDir = join(here, "human");
  const out: DistributionDirs = {};
  if (existsSync(join(agentDir, "index.html"))) out.agent = agentDir;
  if (existsSync(join(humanDir, "index.html"))) out.human = humanDir;
  return out.agent || out.human ? out : undefined;
}

export interface SurfacesWebOptions {
  /** Prebuilt distribution dirs (asset roots). When present, /_agent and /_human serve their contents. */
  distributionDirs?: DistributionDirs;
  /** Loaded distributions (HTML payloads). Used to pick the human SPA's index.html. */
  distributions?: Distributions;
  /** Fallback HTML for the human shell when no human distribution is loaded. */
  humanFallbackHtml: string;
}

/**
 * Register the human SPA shell at /app/* and (when distribution dirs are
 * provided) the static-asset mounts for /_agent and /_human. Mirrors the
 * pattern of registerAccountWebSurfaces from lib/account.
 */
export function registerSurfacesWebSurfaces(app: Hono, opts: SurfacesWebOptions): void {
  if (opts.distributionDirs) mountDistributionAssets(app, opts.distributionDirs);

  const humanHtml = opts.distributions?.human?.indexHtml ?? opts.humanFallbackHtml;
  app.get("/app", (c) => c.redirect("/app/"));
  app.get("/app/*", (c) => c.html(humanHtml));
}
