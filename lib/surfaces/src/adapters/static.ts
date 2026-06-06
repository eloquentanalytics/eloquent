/**
 * eloquentsurfaces/static — optional Node + Hono helpers for serving prebuilt
 * front-end distributions (a dist/agent and dist/human build) alongside the
 * surface routes.
 *
 * This is the one place that touches the filesystem, kept OUT of the core so the
 * framework-neutral library stays dependency-free. A host:
 *   1. builds two front-ends (agent UI, human UI) into separate dirs, each with a
 *      namespaced base path ("/_agent/", "/_human/") so their assets never collide;
 *   2. calls mountDistributionAssets(app, dirs) to serve those assets;
 *   3. calls loadDistributions(dirs) and spreads the result into SurfacesConfig so
 *      the agent_homepage surface serves the right index.html at `/`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import type { Hono } from "hono";
import type { Distribution, Distributions } from "../types.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export interface DistributionDirs {
  /** Directory containing the built agent UI (must hold index.html). */
  agent?: string;
  /** Directory containing the built human UI (must hold index.html). */
  human?: string;
}

function readIndex(dir: string): Distribution | undefined {
  const indexPath = join(dir, "index.html");
  if (!existsSync(indexPath)) return undefined;
  return { indexHtml: readFileSync(indexPath, "utf8") };
}

/**
 * Load each dist dir's index.html into a Distributions object ready to spread
 * into SurfacesConfig. Missing dirs/files are skipped, so the agent_homepage
 * surface cleanly falls back to its stock renderer.
 */
export function loadDistributions(dirs: DistributionDirs): Distributions {
  const out: Distributions = {};
  if (dirs.agent) {
    const d = readIndex(dirs.agent);
    if (d) out.agent = d;
  }
  if (dirs.human) {
    const d = readIndex(dirs.human);
    if (d) out.human = d;
  }
  return out;
}

function serveDir(app: Hono, prefix: string, dir: string): void {
  const root = normalize(dir);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;

  app.get(`${prefix}/*`, (c) => {
    const rel = c.req.path.slice(prefix.length).replace(/^\/+/, "");
    const target = normalize(join(root, rel));
    // Path-traversal guard: the resolved target must stay inside `root`.
    if (target !== root && !target.startsWith(rootPrefix)) return c.text("Not found", 404);
    if (!existsSync(target) || !statSync(target).isFile()) return c.text("Not found", 404);

    const body = readFileSync(target);
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    return c.body(new Uint8Array(body), 200, {
      "content-type": type,
      "cache-control": "public, max-age=3600",
    });
  });
}

/**
 * Mount static assets for prebuilt distributions under namespaced prefixes so two
 * SPAs served at the same `/` never collide. Build each app with the matching
 * base path: agent -> "/_agent/", human -> "/_human/".
 */
export function mountDistributionAssets(app: Hono, dirs: DistributionDirs): void {
  if (dirs.agent) serveDir(app, "/_agent", dirs.agent);
  if (dirs.human) serveDir(app, "/_human", dirs.human);
}
