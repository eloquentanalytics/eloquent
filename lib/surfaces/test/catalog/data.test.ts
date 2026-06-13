/**
 * Tests for the Postgres-backed catalog data layer (`createCatalogStore`).
 *
 * The store implements the catalog_tools semantics over a small `Sql`
 * tagged-template adapter (the same shape the auth validator and its fake use),
 * so these tests stay OFFLINE — no live DB. The fake returns queued row arrays
 * in call order, so each store method that issues N queries is exercised by
 * enqueueing N row arrays.
 *
 * Coverage: the exposure/cohort read filter (reserve hidden; experiment shown
 * only for a matching cohort; live always), the nested access_patterns/modifiers
 * assembly, getSurface single + ambiguous, listModifiers default, and the
 * idempotent upserts / setExposure transitions (asserted via the SQL the store
 * issues).
 *
 * RED until src/catalog/data.js lands.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../../src/catalog/data.js";
import { fingerprintBucket } from "../../src/catalog/cohort.js";
import { createFakeSql } from "../auth/_fake-sql.js";
import { ValidationError } from "../../src/errors.js";

// ---------------------------------------------------------------------------
// row fixtures (snake_case, as Postgres returns)
// ---------------------------------------------------------------------------

function surfaceRow(o: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    service: "jobs",
    pattern_id: "agent_homepage",
    category: "standard",
    exposure: "live",
    metadata: { description: "the agentic web page" },
    registered_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    exposure_since: "2026-06-01T00:00:00.000Z",
    registered_by: null,
    ...o,
  };
}

function accessRow(o: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    service: "jobs",
    pattern_id: "agent_homepage",
    access_key: "rest_form",
    detection_rule: "POST to the tool endpoint",
    tag: "rest_form",
    exposure: "live",
    experiment_id: null,
    metadata: {},
    registered_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...o,
  };
}

function modifierRow(o: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    service: "jobs",
    modifier_id: "markdown_negotiation",
    description: "Markdown representation of any page",
    applies_to: "all",
    detection_rule: "Accept: text/markdown",
    exposure: "live",
    metadata: {},
    registered_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...o,
  };
}

// A fingerprint we can deterministically place in / out of a cohort bucket.
const FP = "7ad6abec8ea0";
const FP_BUCKET = fingerprintBucket(FP, 2);
const OTHER_BUCKET = FP_BUCKET === 0 ? 1 : 0;

let sql: ReturnType<typeof createFakeSql>;
beforeEach(() => {
  sql = createFakeSql();
});

// ---------------------------------------------------------------------------
// listSurfaces — nested assembly
// ---------------------------------------------------------------------------

describe("listSurfaces — nests access_patterns[] and modifiers[] under each surface", () => {
  it("attaches each surface's access patterns and the applicable modifiers", async () => {
    sql.enqueue([surfaceRow()]); // surfaces query
    sql.enqueue([accessRow(), accessRow({ access_key: "webmcp_form", tag: "webmcp", exposure: "live" })]); // access patterns
    sql.enqueue([modifierRow()]); // modifiers
    sql.enqueue([]); // experiments (cohort gate — none needed here)

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({});

    expect(out).toHaveLength(1);
    const s = out[0]!;
    expect(s.service).toBe("jobs");
    expect(s.pattern_id).toBe("agent_homepage");
    expect(s.access_patterns).toHaveLength(2);
    expect(s.access_patterns.map((a) => a.access_key).sort()).toEqual(["rest_form", "webmcp_form"]);
    expect(s.modifiers).toHaveLength(1);
    expect(s.modifiers[0]!.modifier_id).toBe("markdown_negotiation");
  });

  it("only attaches modifiers whose applies_to covers the surface (\"all\" or pattern_id in array)", async () => {
    sql.enqueue([surfaceRow({ pattern_id: "robots_txt" })]);
    sql.enqueue([accessRow({ pattern_id: "robots_txt", access_key: "well_known" })]);
    sql.enqueue([
      modifierRow({ modifier_id: "all_mod", applies_to: "all" }),
      modifierRow({ modifier_id: "scoped_in", applies_to: ["robots_txt"] }),
      modifierRow({ modifier_id: "scoped_out", applies_to: ["agent_homepage"] }),
    ]);
    sql.enqueue([]);

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({});
    const ids = s!.modifiers.map((m) => m.modifier_id).sort();
    expect(ids).toEqual(["all_mod", "scoped_in"]);
  });
});

// ---------------------------------------------------------------------------
// exposure / cohort filter
// ---------------------------------------------------------------------------

describe("listSurfaces — default exposure filter (live ∪ matching-cohort experiment)", () => {
  it("returns live access patterns unconditionally", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([accessRow({ access_key: "live_one", exposure: "live" })]);
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({});
    expect(s!.access_patterns.map((a) => a.access_key)).toEqual(["live_one"]);
  });

  it("hides reserve access patterns by default", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([
      accessRow({ access_key: "live_one", exposure: "live" }),
      accessRow({ access_key: "held_back", exposure: "reserve" }),
    ]);
    sql.enqueue([]);
    sql.enqueue([]);

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({ fingerprint: FP });
    expect(s!.access_patterns.map((a) => a.access_key)).toEqual(["live_one"]);
  });

  it("shows an experiment access pattern only when the fingerprint's cohort matches", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([
      accessRow({ access_key: "live_one", exposure: "live" }),
      accessRow({ access_key: "trial", exposure: "experiment", experiment_id: "exp_in" }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([
      { id: "exp_in", cohort_rule: { by: "fingerprint", mod: 2, bucket: FP_BUCKET } },
    ]); // experiments

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({ fingerprint: FP });
    expect(s!.access_patterns.map((a) => a.access_key).sort()).toEqual(["live_one", "trial"]);
  });

  it("hides an experiment access pattern when the fingerprint's cohort does NOT match", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([
      accessRow({ access_key: "live_one", exposure: "live" }),
      accessRow({ access_key: "trial", exposure: "experiment", experiment_id: "exp_out" }),
    ]);
    sql.enqueue([]);
    sql.enqueue([
      { id: "exp_out", cohort_rule: { by: "fingerprint", mod: 2, bucket: OTHER_BUCKET } },
    ]);

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({ fingerprint: FP });
    expect(s!.access_patterns.map((a) => a.access_key)).toEqual(["live_one"]);
  });

  it("hides experiment patterns entirely when no fingerprint is supplied", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([
      accessRow({ access_key: "live_one", exposure: "live" }),
      accessRow({ access_key: "trial", exposure: "experiment", experiment_id: "exp_in" }),
    ]);
    sql.enqueue([]);
    sql.enqueue([
      { id: "exp_in", cohort_rule: { by: "fingerprint", mod: 2, bucket: FP_BUCKET } },
    ]);

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({}); // no fingerprint
    expect(s!.access_patterns.map((a) => a.access_key)).toEqual(["live_one"]);
  });

  it("with { exposure: 'all' } returns every access pattern incl. reserve, without a cohort gate", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([
      accessRow({ access_key: "live_one", exposure: "live" }),
      accessRow({ access_key: "held_back", exposure: "reserve" }),
      accessRow({ access_key: "trial", exposure: "experiment", experiment_id: "exp_out" }),
    ]);
    sql.enqueue([]); // modifiers
    // No experiments query is needed under exposure:'all' (nothing is cohort-gated).

    const store = createCatalogStore(sql);
    const [s] = await store.listSurfaces({ exposure: "all" });
    expect(s!.access_patterns.map((a) => a.access_key).sort()).toEqual([
      "held_back",
      "live_one",
      "trial",
    ]);
  });

  it("threads the service + category filters into the surfaces query as bound params", async () => {
    sql.enqueue([surfaceRow()]);
    sql.enqueue([]); // access patterns
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const store = createCatalogStore(sql);
    await store.listSurfaces({ service: "jobs", category: "standard" });

    const surfaceCall = sql.calls[0]!;
    expect(surfaceCall.values).toContain("jobs");
    expect(surfaceCall.values).toContain("standard");
  });
});

// ---------------------------------------------------------------------------
// exposure / cohort filter — the SURFACE ROW itself (not just nested patterns)
// ---------------------------------------------------------------------------

describe("listSurfaces — gates the SURFACE row by exposure (default: live ∪ matching-cohort experiment)", () => {
  it("returns live surfaces", async () => {
    sql.enqueue([surfaceRow({ pattern_id: "agent_homepage", exposure: "live" })]);
    sql.enqueue([accessRow({ access_key: "live_one", exposure: "live" })]);
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({});
    expect(out.map((s) => s.pattern_id)).toEqual(["agent_homepage"]);
  });

  it("hides a reserve surface by default", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "service_directory", exposure: "reserve" }),
    ]);
    // access patterns for both surfaces (only the live surface's survive anyway)
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
      accessRow({ pattern_id: "service_directory", access_key: "header_nav", exposure: "reserve" }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({});
    expect(out.map((s) => s.pattern_id)).toEqual(["agent_homepage"]);
  });

  it("hides a deprecated surface by default", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "old_thing", exposure: "deprecated" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({});
    expect(out.map((s) => s.pattern_id)).toEqual(["agent_homepage"]);
  });

  it("with { exposure: 'all' } returns reserve + deprecated surfaces too", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "service_directory", exposure: "reserve" }),
      surfaceRow({ pattern_id: "old_thing", exposure: "deprecated" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
      accessRow({ pattern_id: "service_directory", access_key: "header_nav", exposure: "reserve" }),
    ]);
    sql.enqueue([]); // modifiers
    // no experiments query under exposure:'all'

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({ exposure: "all" });
    expect(out.map((s) => s.pattern_id).sort()).toEqual([
      "agent_homepage",
      "old_thing",
      "service_directory",
    ]);
  });

  it("shows an experiment surface only when one of its experiment access patterns matches the cohort", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "trial_surface", exposure: "experiment" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
      accessRow({
        pattern_id: "trial_surface",
        access_key: "trial",
        exposure: "experiment",
        experiment_id: "exp_in",
      }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([
      { id: "exp_in", cohort_rule: { by: "fingerprint", mod: 2, bucket: FP_BUCKET } },
    ]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({ fingerprint: FP });
    expect(out.map((s) => s.pattern_id).sort()).toEqual(["agent_homepage", "trial_surface"]);
  });

  it("hides an experiment surface when its experiment access pattern's cohort does NOT match", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "trial_surface", exposure: "experiment" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
      accessRow({
        pattern_id: "trial_surface",
        access_key: "trial",
        exposure: "experiment",
        experiment_id: "exp_out",
      }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([
      { id: "exp_out", cohort_rule: { by: "fingerprint", mod: 2, bucket: OTHER_BUCKET } },
    ]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({ fingerprint: FP });
    expect(out.map((s) => s.pattern_id)).toEqual(["agent_homepage"]);
  });

  it("hides an experiment surface entirely when no fingerprint is supplied", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "trial_surface", exposure: "experiment" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "agent_homepage", access_key: "live_one", exposure: "live" }),
      accessRow({
        pattern_id: "trial_surface",
        access_key: "trial",
        exposure: "experiment",
        experiment_id: "exp_in",
      }),
    ]);
    sql.enqueue([]); // modifiers
    sql.enqueue([
      { id: "exp_in", cohort_rule: { by: "fingerprint", mod: 2, bucket: FP_BUCKET } },
    ]); // experiments

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({}); // no fingerprint
    expect(out.map((s) => s.pattern_id)).toEqual(["agent_homepage"]);
  });

  it("with an explicit { exposure: 'reserve' } filter returns only reserve surfaces", async () => {
    sql.enqueue([
      surfaceRow({ pattern_id: "agent_homepage", exposure: "live" }),
      surfaceRow({ pattern_id: "service_directory", exposure: "reserve" }),
    ]);
    sql.enqueue([
      accessRow({ pattern_id: "service_directory", access_key: "header_nav", exposure: "reserve" }),
    ]);
    sql.enqueue([]); // modifiers

    const store = createCatalogStore(sql);
    const out = await store.listSurfaces({ exposure: "reserve" });
    expect(out.map((s) => s.pattern_id)).toEqual(["service_directory"]);
  });
});

// ---------------------------------------------------------------------------
// getSurface
// ---------------------------------------------------------------------------

describe("getSurface", () => {
  it("returns a single surface (with access_patterns) when the pattern_id resolves to one row", async () => {
    sql.enqueue([surfaceRow()]); // surface lookup
    sql.enqueue([accessRow()]); // its access patterns

    const store = createCatalogStore(sql);
    const out = await store.getSurface({ pattern_id: "agent_homepage" });
    expect(Array.isArray(out)).toBe(false);
    const s = out as { pattern_id: string; access_patterns: unknown[] };
    expect(s.pattern_id).toBe("agent_homepage");
    expect(s.access_patterns).toHaveLength(1);
  });

  it("returns an array when the pattern_id exists for multiple services and no service is given", async () => {
    sql.enqueue([
      surfaceRow({ service: "jobs" }),
      surfaceRow({ service: "models" }),
    ]);
    sql.enqueue([accessRow({ service: "jobs" })]);
    sql.enqueue([accessRow({ service: "models" })]);

    const store = createCatalogStore(sql);
    const out = await store.getSurface({ pattern_id: "robots_txt" });
    expect(Array.isArray(out)).toBe(true);
    expect((out as unknown[]).length).toBe(2);
  });

  it("throws ValidationError when pattern_id is missing", async () => {
    const store = createCatalogStore(sql);
    await expect(store.getSurface({} as { pattern_id: string })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("throws ValidationError when no surface matches", async () => {
    sql.enqueue([]); // no rows
    const store = createCatalogStore(sql);
    await expect(store.getSurface({ pattern_id: "nope" })).rejects.toBeInstanceOf(ValidationError);
  });
});

// ---------------------------------------------------------------------------
// listModifiers
// ---------------------------------------------------------------------------

describe("listModifiers", () => {
  it("defaults to live exposure", async () => {
    sql.enqueue([modifierRow()]);
    const store = createCatalogStore(sql);
    const mods = await store.listModifiers({});
    expect(mods).toHaveLength(1);
    expect(sql.calls[0]!.values).toContain("live");
  });

  it("passes through an explicit exposure filter", async () => {
    sql.enqueue([modifierRow({ exposure: "reserve" })]);
    const store = createCatalogStore(sql);
    await store.listModifiers({ exposure: "reserve" });
    expect(sql.calls[0]!.values).toContain("reserve");
  });

  it("returns all modifiers (no exposure bound) under exposure 'all'", async () => {
    sql.enqueue([modifierRow(), modifierRow({ modifier_id: "dry_run", exposure: "reserve" })]);
    const store = createCatalogStore(sql);
    const mods = await store.listModifiers({ exposure: "all" });
    expect(mods).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// mutates — idempotent upserts + transitions, asserted via the issued SQL
// ---------------------------------------------------------------------------

describe("registerSurface — idempotent upsert keyed by (service, pattern_id)", () => {
  it("issues an INSERT ... ON CONFLICT (service, pattern_id) DO UPDATE", async () => {
    sql.enqueue([surfaceRow()]); // RETURNING row
    const store = createCatalogStore(sql);
    await store.registerSurface({
      service: "jobs",
      pattern_id: "agent_homepage",
      category: "standard",
      metadata: { description: "x" },
    });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/insert into surfaces\.surface/i);
    expect(text).toMatch(/on conflict\s*\(\s*service\s*,\s*pattern_id\s*\)/i);
    expect(text).toMatch(/do update/i);
    expect(sql.calls[0]!.values).toContain("jobs");
    expect(sql.calls[0]!.values).toContain("agent_homepage");
  });

  it("defaults exposure to 'reserve' on the insert leg (held back on first registration)", async () => {
    sql.enqueue([surfaceRow({ exposure: "reserve" })]);
    const store = createCatalogStore(sql);
    await store.registerSurface({
      service: "jobs",
      pattern_id: "new_surface",
      category: "speculative",
      metadata: {},
    });
    expect(sql.calls[0]!.values).toContain("reserve");
  });
});

describe("registerAccessPattern — idempotent upsert keyed by (service, pattern_id, access_key)", () => {
  it("issues an INSERT ... ON CONFLICT (service, pattern_id, access_key) DO UPDATE", async () => {
    sql.enqueue([accessRow()]);
    const store = createCatalogStore(sql);
    await store.registerAccessPattern({
      service: "jobs",
      pattern_id: "agent_homepage",
      access_key: "rest_form",
      detection_rule: "POST ...",
    });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/insert into surfaces\.access_pattern/i);
    expect(text).toMatch(/on conflict\s*\(\s*service\s*,\s*pattern_id\s*,\s*access_key\s*\)/i);
    expect(sql.calls[0]!.values).toEqual(
      expect.arrayContaining(["jobs", "agent_homepage", "rest_form"]),
    );
  });
});

describe("registerModifier — idempotent upsert keyed by (service, modifier_id)", () => {
  it("issues an INSERT ... ON CONFLICT (service, modifier_id) DO UPDATE", async () => {
    sql.enqueue([modifierRow()]);
    const store = createCatalogStore(sql);
    await store.registerModifier({
      service: "jobs",
      modifier_id: "markdown_negotiation",
      description: "Markdown",
      applies_to: "all",
      detection_rule: "Accept: text/markdown",
    });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/insert into surfaces\.modifier/i);
    expect(text).toMatch(/on conflict\s*\(\s*service\s*,\s*modifier_id\s*\)/i);
  });
});

describe("setExposure — moves a surface or access pattern + stamps exposure_since", () => {
  it("updates the surface exposure and stamps exposure_since when no access_key is given", async () => {
    sql.enqueue([surfaceRow({ exposure: "live" })]);
    const store = createCatalogStore(sql);
    await store.setExposure({ service: "jobs", pattern_id: "agent_homepage", exposure: "live" });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/update surfaces\.surface/i);
    expect(text).toMatch(/exposure_since\s*=\s*now\(\)/i);
    expect(sql.calls[0]!.values).toContain("live");
  });

  it("updates the access pattern exposure when an access_key is given", async () => {
    sql.enqueue([accessRow({ exposure: "experiment" })]);
    const store = createCatalogStore(sql);
    await store.setExposure({
      service: "jobs",
      pattern_id: "agent_homepage",
      access_key: "webmcp_form",
      exposure: "experiment",
    });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/update surfaces\.access_pattern/i);
    expect(sql.calls[0]!.values).toEqual(
      expect.arrayContaining(["jobs", "agent_homepage", "webmcp_form", "experiment"]),
    );
  });

  it("throws ValidationError on an unknown exposure value", async () => {
    const store = createCatalogStore(sql);
    await expect(
      store.setExposure({
        service: "jobs",
        pattern_id: "agent_homepage",
        exposure: "bogus" as never,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("throws ValidationError (404 shape) when the surface to transition is absent", async () => {
    sql.enqueue([]); // no RETURNING row
    const store = createCatalogStore(sql);
    await expect(
      store.setExposure({ service: "jobs", pattern_id: "missing", exposure: "live" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("updateSurface — partial patch of metadata/category", () => {
  it("issues an UPDATE and returns the patched row", async () => {
    sql.enqueue([surfaceRow({ category: "emerging" })]);
    const store = createCatalogStore(sql);
    const out = await store.updateSurface({
      service: "jobs",
      pattern_id: "agent_homepage",
      patch: { category: "emerging" },
    });
    expect(out.category).toBe("emerging");
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/update surfaces\.surface/i);
  });

  it("throws ValidationError when the surface is absent (404)", async () => {
    sql.enqueue([]);
    const store = createCatalogStore(sql);
    await expect(
      store.updateSurface({ service: "jobs", pattern_id: "missing", patch: { category: "standard" } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("upsertExperiment — idempotent on id", () => {
  it("issues an INSERT ... ON CONFLICT (id) DO UPDATE", async () => {
    sql.enqueue([{ id: "exp_x" }]);
    const store = createCatalogStore(sql);
    await store.upsertExperiment({
      id: "exp_x",
      hypothesis: "annotated forms lift invocation",
      cohort_rule: { by: "fingerprint", mod: 2, bucket: 1 },
      variants: [{ key: "plain" }, { key: "annotated" }],
    });
    const text = sql.calls[0]!.strings.join("?");
    expect(text).toMatch(/insert into surfaces\.experiment/i);
    expect(text).toMatch(/on conflict\s*\(\s*id\s*\)/i);
    expect(sql.calls[0]!.values).toContain("exp_x");
  });
});
