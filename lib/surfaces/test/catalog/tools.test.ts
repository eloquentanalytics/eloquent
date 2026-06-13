/**
 * Tests for the catalog Backend tools — the ToolDescriptors + ToolHandlers that
 * wire the persisted catalog store as `list_surfaces` / `get_surface` /
 * `list_modifiers` (reads) and `register_surface` / `register_access_pattern` /
 * `register_modifier` / `set_exposure` / `update_surface` / `upsert_experiment`
 * (mutates), per catalog_tools.
 *
 * These are offline: the handlers run against a store backed by the fake sql.
 *
 * RED until src/catalog/tools.js lands.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createCatalogBackend, CATALOG_READ_TOOLS, CATALOG_MUTATE_TOOLS } from "../../src/catalog/tools.js";
import { createCatalogStore } from "../../src/catalog/data.js";
import { createFakeSql } from "../auth/_fake-sql.js";
import type { ToolCall, RequestContext } from "../../src/types.js";

function call(tool: string, args: unknown): ToolCall {
  return {
    tool,
    args,
    surface_id: "site_tool_invocation",
    principal: { kind: "anonymous" },
    request_id: "req-1",
  };
}

// The catalog handlers do not touch RequestContext; a bare cast is enough.
const ctx = {} as RequestContext;

let sql: ReturnType<typeof createFakeSql>;
beforeEach(() => {
  sql = createFakeSql();
});

function backend() {
  return createCatalogBackend(createCatalogStore(sql));
}

describe("catalog Backend — handler map", () => {
  it("exposes the three read tools and six mutate tools", () => {
    const b = backend();
    const names = Object.keys(b.handlers).sort();
    expect(names).toEqual(
      [
        "get_surface",
        "list_modifiers",
        "list_surfaces",
        "register_access_pattern",
        "register_modifier",
        "register_surface",
        "set_exposure",
        "update_surface",
        "upsert_experiment",
      ].sort(),
    );
  });

  it("carries a descriptor for every handler", () => {
    const b = backend();
    for (const name of Object.keys(b.handlers)) {
      expect(b.descriptors?.[name], `descriptor for ${name}`).toBeTruthy();
      expect(b.descriptors?.[name]?.name).toBe(name);
    }
  });
});

describe("read-tool descriptors are annotated read-only / closed-world", () => {
  it("each read descriptor has readOnlyHint:true, openWorldHint:false", () => {
    for (const name of CATALOG_READ_TOOLS) {
      const b = backend();
      const d = b.descriptors?.[name];
      expect(d?.annotations?.readOnlyHint, name).toBe(true);
      expect(d?.annotations?.openWorldHint, name).toBe(false);
    }
  });
});

describe("mutate-tool descriptors are marked for the internal gate", () => {
  it("each mutate descriptor is NOT read-only and is flagged destructive or non-readonly", () => {
    for (const name of CATALOG_MUTATE_TOOLS) {
      const b = backend();
      const d = b.descriptors?.[name];
      expect(d?.annotations?.readOnlyHint, name).not.toBe(true);
    }
  });
});

describe("list_surfaces handler — forwards args to the store", () => {
  it("returns the assembled, exposure-filtered surfaces", async () => {
    sql.enqueue([
      {
        service: "jobs",
        pattern_id: "agent_homepage",
        category: "standard",
        exposure: "live",
        metadata: {},
      },
    ]);
    sql.enqueue([]); // access patterns
    sql.enqueue([]); // modifiers
    sql.enqueue([]); // experiments

    const out = (await backend().handlers.list_surfaces!(
      call("list_surfaces", { fingerprint: "7ad6abec8ea0" }),
      ctx,
    )) as Array<{ pattern_id: string }>;
    expect(out).toHaveLength(1);
    expect(out[0]!.pattern_id).toBe("agent_homepage");
  });
});

describe("get_surface handler", () => {
  it("returns the surface for a pattern_id", async () => {
    sql.enqueue([
      {
        service: "jobs",
        pattern_id: "robots_txt",
        category: "standard",
        exposure: "live",
        metadata: {},
      },
    ]);
    sql.enqueue([]); // access patterns

    const out = (await backend().handlers.get_surface!(
      call("get_surface", { pattern_id: "robots_txt" }),
      ctx,
    )) as { pattern_id: string };
    expect(out.pattern_id).toBe("robots_txt");
  });
});

describe("list_modifiers handler", () => {
  it("returns the modifiers list", async () => {
    sql.enqueue([
      {
        service: "jobs",
        modifier_id: "markdown_negotiation",
        description: "md",
        applies_to: "all",
        detection_rule: "Accept: text/markdown",
        exposure: "live",
        metadata: {},
      },
    ]);
    const out = (await backend().handlers.list_modifiers!(
      call("list_modifiers", {}),
      ctx,
    )) as unknown[];
    expect(out).toHaveLength(1);
  });
});

describe("mutate handlers dispatch to the store", () => {
  it("register_surface upserts and returns the row", async () => {
    sql.enqueue([
      { service: "jobs", pattern_id: "x", category: "standard", exposure: "reserve", metadata: {} },
    ]);
    const out = (await backend().handlers.register_surface!(
      call("register_surface", {
        service: "jobs",
        pattern_id: "x",
        category: "standard",
        metadata: {},
      }),
      ctx,
    )) as { pattern_id: string };
    expect(out.pattern_id).toBe("x");
    expect(sql.calls[0]!.strings.join("?")).toMatch(/insert into surfaces\.surface/i);
  });

  it("set_exposure transitions and returns the row", async () => {
    sql.enqueue([
      { service: "jobs", pattern_id: "x", category: "standard", exposure: "live", metadata: {} },
    ]);
    const out = (await backend().handlers.set_exposure!(
      call("set_exposure", { service: "jobs", pattern_id: "x", exposure: "live" }),
      ctx,
    )) as { exposure: string };
    expect(out.exposure).toBe("live");
  });

  it("upsert_experiment upserts and returns the row", async () => {
    sql.enqueue([{ id: "exp_y" }]);
    const out = (await backend().handlers.upsert_experiment!(
      call("upsert_experiment", {
        id: "exp_y",
        hypothesis: "h",
        cohort_rule: { by: "fingerprint", mod: 2, bucket: 0 },
        variants: [],
      }),
      ctx,
    )) as { id: string };
    expect(out.id).toBe("exp_y");
  });
});
