/**
 * mountWeb — bolts the two browser-facing web surfaces onto the complete
 * Hono app. Mirrors the shape of lib/account/src/web/mount.ts but without
 * the eloquentsurfaces dependency, which complete does not yet take.
 *
 * Three-face routing (mirroring account):
 *   - GET /              → agent console index.html (web/agent/index.html)
 *   - GET /_agent/app.js → agent ESM module
 *   - GET /app/*         → human operator dashboard static files
 *
 * The handlers read the source files synchronously at registration time
 * so the test bucket can hit `app.request("/...")` deterministically
 * without any cwd / dirent juggling. Production reads the same files
 * from the same paths on disk; the docker image bakes them in alongside
 * the compiled JS (see Dockerfile).
 *
 * The /app/* response also carries a `Link: rel="alternate"` header
 * pointing back at the agent console at /, per web-human.md §3. This is
 * the clean, standards-based routing signal that survives even if the
 * surfaces library never wires in.
 */

import { readFileSync, existsSync } from "node:fs";
import { join, normalize } from "node:path";
import type { Hono } from "hono";
import type { OpenAPIHono } from "@hono/zod-openapi";

/**
 * mountWeb accepts either a vanilla Hono app or an OpenAPIHono — the API
 * surface is the same `app.get(path, handler)` either way.
 */
type WebHostApp = Hono<any, any, any> | OpenAPIHono<any, any, any>;

export interface MountWebOptions {
  /** Absolute path to the agent shell directory (index.html + app.js). */
  agentDir: string;
  /** Absolute path to the human shell directory (index.html + app.js + styles.css). */
  humanDir: string;
  /**
   * Canonical agent-interface URL stamped into the /app/* Link header.
   * Defaults to "/" which is portable across environments.
   */
  agentInterfaceUrl?: string;
}

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-cache",
};
const CSS_HEADERS = {
  "content-type": "text/css; charset=utf-8",
  "cache-control": "no-cache",
};
const JS_HEADERS = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": "no-cache",
};

function readOrEmpty(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Mount the agent console at / and /_agent/app.js, and the human operator
 * dashboard at /app/, /app/styles.css, /app/app.js.
 *
 * The handlers are no-ops if the underlying file is missing — this keeps
 * production tolerant to a partial deploy while tests catch the missing
 * file at assertion time (200 → 404).
 */
export function mountWeb(app: WebHostApp, opts: MountWebOptions): void {
  const agentHtml = readOrEmpty(join(opts.agentDir, "index.html"));
  const agentJs = readOrEmpty(join(opts.agentDir, "app.js"));
  const humanHtml = readOrEmpty(join(opts.humanDir, "index.html"));
  const humanCss = readOrEmpty(join(opts.humanDir, "styles.css"));
  const humanJs = readOrEmpty(join(opts.humanDir, "app.js"));

  const agentInterfaceUrl = opts.agentInterfaceUrl ?? "/";
  const linkHeader =
    `<${agentInterfaceUrl}>; rel="alternate"; type="text/html"; title="Agent console"`;

  // ---- Agent shell ----------------------------------------------------------
  app.get("/", (c) => {
    if (agentHtml === null) return c.text("Agent shell missing", 500);
    return new Response(agentHtml, { status: 200, headers: HTML_HEADERS });
  });

  app.get("/_agent/app.js", (c) => {
    if (agentJs === null) return c.text("Agent app.js missing", 404);
    return new Response(agentJs, { status: 200, headers: JS_HEADERS });
  });

  // ---- Human shell ----------------------------------------------------------
  // GET /app (no trailing slash) → redirect to /app/ so the relative asset
  // URLs in index.html resolve correctly.
  app.get("/app", (c) => c.redirect("/app/", 302));

  app.get("/app/", (c) => {
    if (humanHtml === null) return c.text("Human shell missing", 500);
    return new Response(humanHtml, {
      status: 200,
      headers: { ...HTML_HEADERS, link: linkHeader },
    });
  });

  app.get("/app/styles.css", (c) => {
    if (humanCss === null) return c.text("styles.css missing", 404);
    return new Response(humanCss, {
      status: 200,
      headers: { ...CSS_HEADERS, link: linkHeader },
    });
  });

  app.get("/app/app.js", (c) => {
    if (humanJs === null) return c.text("app.js missing", 404);
    return new Response(humanJs, {
      status: 200,
      headers: { ...JS_HEADERS, link: linkHeader },
    });
  });

  // Any other /app/* asset — 404. The human shell does not load any other
  // assets in v1, so a 404 here is the honest answer (matches the test
  // and matches what would happen with a stricter static handler).
  app.get("/app/*", (c) => {
    const url = new URL(c.req.url);
    // Defensive normalization (the test calls /app/no-such-file).
    const path = normalize(url.pathname);
    // Allow /app/ and the three known assets via the explicit handlers
    // above; everything else falls through to this 404.
    if (
      path === "/app/" ||
      path === "/app/styles.css" ||
      path === "/app/app.js"
    ) {
      return c.text("Not found", 404);
    }
    return c.text("Not found", 404);
  });
}
