/**
 * Tests for wiring the persisted catalog into the live surfaces site (Part 2
 * catalog_site / boot_registration / web_shells).
 *
 * These stay OFFLINE: the "live" store is `createCatalogStore` over the fake sql,
 * the same shape the real postgres.js client satisfies. They cover the four
 * wiring legs the deployable adds:
 *   1. config parses SURFACES_DATABASE_URL (optional; empty == unset).
 *   2. boot self-registration maps the in-memory fleet to register_surface
 *      upserts and is fire-and-retry / non-blocking / idempotent.
 *   3. createSurfacesApp(store) serves the catalog READ tools from the store.
 *   4. the agent homepage renders the catalog projection from the store.
 *
 * The default (no-store) path is covered by app.test.ts / service.test.ts and
 * must stay the in-process registry behavior.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createSurfacesApp } from "../../src/app.js";
import { parseEnv } from "../../src/config.js";
import { createCatalogStore } from "../../src/catalog/data.js";
import {
  registerSelfCatalog,
  fleetToRegisterArgs,
  surfaceToRegisterArgs,
} from "../../src/catalog/boot.js";
import { renderCatalogAgentHomepage } from "../../src/catalog/homepage.js";
import { createFakeSql } from "../auth/_fake-sql.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import type { CatalogStore, Sql } from "../../src/catalog/data.js";
import type { SurfaceRegistration, SurfacesConfig } from "../../src/types.js";

/**
 * A content-routed fake `Sql`. Unlike the call-order fake, it returns rows by
 * matching the query text, so it is robust to the async boot-registration
 * upserts that run concurrently with the read under test (order-independent).
 */
function routedSql(routes: { match: RegExp; rows: unknown[] }[]): Sql {
  return ((strings: TemplateStringsArray) => {
    const text = strings.join(" ");
    for (const r of routes) {
      if (r.match.test(text)) return Promise.resolve(r.rows);
    }
    return Promise.resolve([]);
  }) as Sql;
}

const CONFIG: SurfacesConfig = {
  serviceName: "Eloquent Surfaces",
  baseUrl: "http://test.local",
  contact: "ops@test.local",
};

// ---------------------------------------------------------------------------
// 1. config — SURFACES_DATABASE_URL
// ---------------------------------------------------------------------------

describe("parseEnv — SURFACES_DATABASE_URL", () => {
  it("leaves databaseUrl undefined when the env var is absent", () => {
    const parsed = parseEnv({ BASE_URL: "http://test.local" } as NodeJS.ProcessEnv);
    expect(parsed.databaseUrl).toBeUndefined();
  });

  it("treats an empty / whitespace value as unset", () => {
    const parsed = parseEnv({ SURFACES_DATABASE_URL: "   " } as NodeJS.ProcessEnv);
    expect(parsed.databaseUrl).toBeUndefined();
  });

  it("reads a real connection string", () => {
    const url = "postgresql://surfaces:smsbot@localhost:5432/dial";
    const parsed = parseEnv({ SURFACES_DATABASE_URL: url } as NodeJS.ProcessEnv);
    expect(parsed.databaseUrl).toBe(url);
  });
});

// ---------------------------------------------------------------------------
// 2. boot self-registration
// ---------------------------------------------------------------------------

const sampleSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "robots_txt",
    category: "standard",
    user_types: ["coding_agent"],
    description: "Robots exclusion policy.",
    user_story: "As an agent I read robots.txt.",
    artifacts: ["GET /robots.txt"],
    detection_rule: "GET /robots.txt",
    standard_refs: ["RFC 9309"],
  },
  mount() {
    /* active */
  },
};

const declOnlySurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "a2a_agent_card",
    category: "standard",
    user_types: ["coding_agent"],
    description: "A2A card (declaration-only).",
    user_story: "As an agent I read the card.",
    artifacts: ["/.well-known/agent.json"],
    detection_rule: "GET /.well-known/agent.json",
  },
  // no mount -> declaration-only
};

describe("surfaceToRegisterArgs — fleet -> register_surface payload", () => {
  it("carries the full metadata blob and the active marker for an active surface", () => {
    const args = surfaceToRegisterArgs(sampleSurface, "surfaces");
    expect(args.service).toBe("surfaces");
    expect(args.pattern_id).toBe("robots_txt");
    expect(args.category).toBe("standard");
    expect(args.registered_by).toBe("surfaces");
    expect(args.metadata).toMatchObject({
      description: "Robots exclusion policy.",
      detection_rule: "GET /robots.txt",
      standard_refs: ["RFC 9309"],
      active: true,
    });
    // The site's own builtins are MOUNTED and SERVING — they register at
    // exposure 'live', not held back in reserve.
    expect(args.exposure).toBe("live");
  });

  it("registers a mounted builtin at exposure 'live' (it is shipping, not held back)", () => {
    const args = surfaceToRegisterArgs(sampleSurface, "surfaces");
    expect(args.exposure).toBe("live");
  });

  it("marks a mount-less surface declaration-only (active:false)", () => {
    const args = surfaceToRegisterArgs(declOnlySurface, "surfaces");
    expect((args.metadata as { active: boolean }).active).toBe(false);
  });

  it("maps a whole fleet, one payload per registration", () => {
    const out = fleetToRegisterArgs([sampleSurface, declOnlySurface], "surfaces");
    expect(out).toHaveLength(2);
    expect(out.map((a) => a.pattern_id)).toEqual(["robots_txt", "a2a_agent_card"]);
  });
});

describe("registerSelfCatalog — fire-and-retry, idempotent, non-blocking", () => {
  let sql: ReturnType<typeof createFakeSql>;
  let store: CatalogStore;
  beforeEach(() => {
    sql = createFakeSql();
    // Each registerSurface RETURNING ... yields one row; default it.
    sql.setDefault([{ service: "surfaces", pattern_id: "x", category: "standard", exposure: "reserve", metadata: {} }]);
    store = createCatalogStore(sql);
  });

  it("upserts every entry in the fleet (one register_surface call each)", async () => {
    await registerSelfCatalog(store, [sampleSurface, declOnlySurface], { service: "surfaces" });
    const inserts = sql.calls.filter((c) => /insert into surfaces\.surface/i.test(c.strings.join("?")));
    expect(inserts).toHaveLength(2);
  });

  it("registers each self/builtin surface at exposure 'live' (mounted + serving, not held back)", async () => {
    await registerSelfCatalog(store, [sampleSurface, declOnlySurface], { service: "surfaces" });
    const inserts = sql.calls.filter((c) => /insert into surfaces\.surface/i.test(c.strings.join("?")));
    expect(inserts).toHaveLength(2);
    // The insert leg binds the exposure value; every self-registration is 'live'.
    for (const ins of inserts) {
      expect(ins.values).toContain("live");
      expect(ins.values).not.toContain("reserve");
    }
  });

  it("retries on failure and gives up after maxAttempts without throwing", async () => {
    let attempts = 0;
    const failingStore: CatalogStore = {
      ...store,
      registerSurface: async (args) => {
        attempts += 1;
        throw new Error("catalog unreachable");
        return args as never;
      },
    };
    const sleeps: number[] = [];
    // Must resolve (not throw) — it is non-blocking by contract.
    await expect(
      registerSelfCatalog(failingStore, [sampleSurface], {
        maxAttempts: 3,
        sleep: async (ms) => void sleeps.push(ms),
      }),
    ).resolves.toBeUndefined();
    expect(attempts).toBe(3);
    // Backoff doubles between attempts (slept after attempts 1 and 2).
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("succeeds on a later attempt after transient failures", async () => {
    let attempts = 0;
    const flakyStore: CatalogStore = {
      ...store,
      registerSurface: async (args) => {
        attempts += 1;
        if (attempts < 3) throw new Error("transient");
        return args as never;
      },
    };
    await registerSelfCatalog(flakyStore, [sampleSurface], { sleep: async () => {} });
    expect(attempts).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 3. createSurfacesApp(store) — reads served from the store
// ---------------------------------------------------------------------------

/** Routes for a store that returns one live surface from list_surfaces. */
function oneSurfaceRoutes(): { match: RegExp; rows: unknown[] }[] {
  return [
    // register_surface upserts (boot) — return a row so boot doesn't error.
    { match: /insert into surfaces\.surface/i, rows: [{ service: "surfaces", pattern_id: "x", category: "standard", exposure: "reserve", metadata: {} }] },
    { match: /from surfaces\.surface/i, rows: [{ service: "surfaces", pattern_id: "robots_txt", category: "standard", exposure: "live", metadata: { description: "robots" } }] },
    { match: /from surfaces\.access_pattern/i, rows: [] },
    { match: /from surfaces\.modifier/i, rows: [] },
  ];
}

describe("createSurfacesApp(store) — catalog reads from the persisted store", () => {
  it("registers the list_modifiers endpoint only when a store is wired", async () => {
    const sql = routedSql(oneSurfaceRoutes());
    const app = createSurfacesApp(CONFIG, { catalogStore: createCatalogStore(sql), telemetry: () => {} });
    const res = await app.request("/api/tools/list_modifiers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it("does NOT mount list_modifiers without a store", async () => {
    const app = createSurfacesApp(CONFIG, { telemetry: () => {} });
    const res = await app.request("/api/tools/list_modifiers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(404);
  });

  it("serves list_surfaces from the store (persisted row, not the registry)", async () => {
    const sql = routedSql(oneSurfaceRoutes());
    const app = createSurfacesApp(CONFIG, { catalogStore: createCatalogStore(sql), telemetry: () => {} });
    const res = await app.request("/api/tools/list_surfaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Array<{ pattern_id: string; access_patterns: unknown[] }>;
    expect(data).toHaveLength(1);
    expect(data[0]!.pattern_id).toBe("robots_txt");
    // The catalog shape nests access_patterns — proof it came from the store,
    // not the flat registry metadata (which has no access_patterns field).
    expect(Array.isArray(data[0]!.access_patterns)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. catalog-driven agent homepage
// ---------------------------------------------------------------------------

describe("renderCatalogAgentHomepage — renders the catalog projection", () => {
  it("lists surfaces and modifiers from the store", async () => {
    // renderCatalogAgentHomepage runs list_surfaces + list_modifiers
    // CONCURRENTLY (Promise.all), so route by query text, not call order.
    const sql = routedSql([
      { match: /from surfaces\.surface/i, rows: [{ service: "jobs", pattern_id: "agent_homepage", category: "standard", exposure: "live", metadata: { description: "the agentic page" } }] },
      { match: /from surfaces\.access_pattern/i, rows: [{ service: "jobs", pattern_id: "agent_homepage", access_key: "rest_form", detection_rule: "POST form", tag: "rest_form", exposure: "live", experiment_id: null, metadata: {} }] },
      { match: /from surfaces\.modifier/i, rows: [{ service: "jobs", modifier_id: "markdown_negotiation", description: "Markdown of any page", applies_to: "all", detection_rule: "Accept: text/markdown", exposure: "live", metadata: {} }] },
    ]);

    const html = await renderCatalogAgentHomepage(createCatalogStore(sql), CONFIG, "7ad6abec8ea0");
    expect(html).toContain("agent_homepage");
    expect(html).toContain("rest_form");
    expect(html).toContain("markdown_negotiation");
    expect(html).toContain("1 surface(s) live");
  });

  it("the store-wired app serves the catalog homepage at GET /", async () => {
    // GET / triggers renderCatalogAgentHomepage -> list_surfaces + list_modifiers;
    // routed sql is order-independent against concurrent boot writes.
    const sql = routedSql(oneSurfaceRoutes());
    const app = createSurfacesApp(CONFIG, { catalogStore: createCatalogStore(sql), telemetry: () => {} });
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("persisted surface catalog");
    expect(body).toContain("robots_txt");
  });
});

// ---------------------------------------------------------------------------
// boot self-registration fires from createSurfacesApp(store) — non-blocking
// ---------------------------------------------------------------------------

describe("createSurfacesApp(store) — boot self-registration", () => {
  it("upserts the site's own fleet into the catalog on boot", async () => {
    const sql = createFakeSql();
    sql.setDefault([
      { service: "surfaces", pattern_id: "x", category: "standard", exposure: "reserve", metadata: {} },
    ]);
    createSurfacesApp(CONFIG, { catalogStore: createCatalogStore(sql), telemetry: () => {} });
    // Boot registration is fire-and-forget; let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 50));
    const inserts = sql.calls.filter((c) => /insert into surfaces\.surface/i.test(c.strings.join("?")));
    // One upsert per registered surface in the boot fleet (builtins + the two
    // site surfaces). At minimum the builtins were registered.
    expect(inserts.length).toBeGreaterThanOrEqual(builtinSurfaces.length);
  });
});
