/**
 * human-inventory.test.ts — regression guard for the human dashboard service inventory (SPEC §11)
 *
 * The human dashboard hardcodes the service list in two places:
 *   - src/web/human/index.html  — `data-svc` attributes on .svc-chip labels
 *   - src/web/human/app.js      — `const SVC_ABBR = { ... }` map
 *
 * This test reads both files and asserts:
 *   (a) the chip data-svc set and the SVC_ABBR key set are EQUAL to each other
 *   (b) both contain every canonical service from docker-compose.yml:
 *       account, agents, caddy, jobs, list, lookup, models, polls, redis, surfaces, tail
 *   (c) neither contains the stale alias "complete" (renamed to "jobs" in the compose file)
 *
 * These tests are written against spec, NOT current source.  They will be RED
 * until the src leg updates index.html and app.js.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(__dirname, "../src/web");

const humanHtml = readFileSync(resolve(webRoot, "human/index.html"), "utf-8");
const humanAppJs = readFileSync(resolve(webRoot, "human/app.js"), "utf-8");

// ---------------------------------------------------------------------------
// Parse chip data-svc values from index.html
// ---------------------------------------------------------------------------
function parseChipServices(html: string): Set<string> {
  const svcs = new Set<string>();
  for (const m of html.matchAll(/data-svc="([^"]+)"/g)) {
    svcs.add(m[1]);
  }
  return svcs;
}

// ---------------------------------------------------------------------------
// Parse SVC_ABBR keys from app.js
// ---------------------------------------------------------------------------
function parseSvcAbbrKeys(js: string): Set<string> {
  // Match the SVC_ABBR object literal:
  //   const SVC_ABBR = { account: "acc", complete: "cmp", ... };
  const m = js.match(/const\s+SVC_ABBR\s*=\s*\{([^}]+)\}/);
  if (!m) throw new Error("SVC_ABBR constant not found in app.js");
  const body = m[1];
  const keys = new Set<string>();
  for (const km of body.matchAll(/(\w+)\s*:/g)) {
    keys.add(km[1]);
  }
  return keys;
}

// ---------------------------------------------------------------------------
// Canonical service set (from docker-compose.yml, 11 services)
// ---------------------------------------------------------------------------
const CANONICAL: ReadonlySet<string> = new Set([
  "account",
  "agents",
  "caddy",
  "jobs",
  "list",
  "lookup",
  "models",
  "polls",
  "redis",
  "surfaces",
  "tail",
]);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("human dashboard service inventory (SPEC §11)", () => {
  const chipSvcs = parseChipServices(humanHtml);
  const abbrKeys = parseSvcAbbrKeys(humanAppJs);

  it("(a) chip data-svc set and SVC_ABBR key set are equal", () => {
    const chipArr = [...chipSvcs].sort();
    const abbrArr = [...abbrKeys].sort();
    expect(chipArr, "chip data-svc values").toEqual(abbrArr);
  });

  it("(b) both include all 11 canonical services", () => {
    for (const svc of CANONICAL) {
      expect(chipSvcs, `index.html chips missing: ${svc}`).toContain(svc);
      expect(abbrKeys, `SVC_ABBR missing key: ${svc}`).toContain(svc);
    }
  });

  it('(c) stale alias "complete" is absent from chips', () => {
    expect(chipSvcs, 'chip data-svc contains stale "complete"').not.toContain("complete");
  });

  it('(c) stale alias "complete" is absent from SVC_ABBR', () => {
    expect(abbrKeys, 'SVC_ABBR contains stale "complete" key').not.toContain("complete");
  });
});
