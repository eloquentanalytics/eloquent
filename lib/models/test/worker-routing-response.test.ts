/**
 * worker-routing-response.test.ts — SPEC §9.4 response shape verification.
 *
 * Tests that GET /api/models/:id/workers returns ONLY the shape defined in
 * SPEC §9.4, specifically excluding model_patterns from the worker objects.
 *
 * This test uses the REAL app factory (createModelsApp) against fake deps,
 * so it catches response-shape leaks that the simulation in routes-models.test.ts
 * would miss.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createModelsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  fetchApp,
  bearer,
  OWNER_BEARER,
  type AuthTestHarness,
} from "./_auth-setup.js";
import { makeWorker } from "./_setup.js";

describe("GET /api/models/:id/workers response shape (SPEC §9.4)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);

    // Seed a worker whose model_patterns match "gpt-4o-2024-11-20"
    // so it will be in the matching set
    const worker = makeWorker({
      id: "worker-1",
      specialist_id: "spec-worker-1",
      name: "OpenAI Worker",
      provider: "openai",
      model_patterns: ["gpt-*"],
      capacity: 3,
      status: "active",
    });

    h.sql.onQuery("workers", [worker]);
    app = createModelsApp(h.deps as unknown as AppDeps);
  });

  it("returns workers with ONLY the SPEC §9.4 shape (id, specialist_id, name, provider, capacity, status)", async () => {
    const res = await fetchApp(app, "/api/models/gpt-4o-2024-11-20/workers", {
      headers: bearer(OWNER_BEARER),
    });

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveProperty("workers");
    expect(Array.isArray(body.workers)).toBe(true);
    expect(body.workers).toHaveLength(1);

    const worker = body.workers[0];

    // Assert SPEC §9.4 required fields are present
    expect(worker).toHaveProperty("id");
    expect(worker).toHaveProperty("specialist_id");
    expect(worker).toHaveProperty("name");
    expect(worker).toHaveProperty("provider");
    expect(worker).toHaveProperty("capacity");
    expect(worker).toHaveProperty("status");

    // Assert model_patterns is NOT in the response
    expect(worker).not.toHaveProperty("model_patterns");

    // Assert no other unexpected fields (SPEC §9.4 is precise)
    const expectedKeys = ["id", "specialist_id", "name", "provider", "capacity", "status"];
    const actualKeys = Object.keys(worker).sort();
    expect(actualKeys.sort()).toEqual(expectedKeys.sort());
  });

  it("omits model_patterns even when it's in the database row", async () => {
    const res = await fetchApp(app, "/api/models/gpt-4o-2024-11-20/workers", {
      headers: bearer(OWNER_BEARER),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    const worker = body.workers[0];

    // Double-check the worker has patterns in the db (the handler is selecting it)
    // but doesn't expose it in the response
    expect(worker.model_patterns).toBeUndefined();
    expect(JSON.stringify(worker)).not.toContain("model_patterns");
  });
});
