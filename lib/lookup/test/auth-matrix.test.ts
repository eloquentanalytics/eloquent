/**
 * auth-matrix.test.ts — SPEC §7.3 full read/write auth matrix.
 *
 * Validates that the order-dependent gating in createLookupRoutes actually
 * holds for EVERY route in the matrix:
 *
 *   Read routes (registered before requireMaster):
 *     GET  /api/lookup
 *     GET  /api/lookup/:key
 *     GET  /api/lookup/:key/history
 *     GET  /api/lookup/:key/prompts
 *   → any valid bearer is ACCEPTED (non-master included)
 *   → no-bearer / invalid bearer is REJECTED (401)
 *
 *   Write routes (registered after requireMaster):
 *     POST   /api/lookup/:key
 *     PATCH  /api/lookup/:key
 *     PATCH  /api/lookup/:key/assessments/:id
 *     DELETE /api/lookup/:key
 *     POST   /api/lookup/:key/assess
 *   → valid non-master bearer is REJECTED (403 "Master key required")
 *   → master key is ACCEPTED (reaches the handler — non-auth response)
 *
 * Uses the real createLookupApp with in-memory store; drives the same
 * harness as auth-bearer.test.ts and auth-master.test.ts.
 *
 * If the registration order in src/routes/lookup.ts were reversed (writes
 * before requireMaster middleware), every write-route non-master assertion
 * would fail — confirming these tests genuinely exercise the gate.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createLookupApp, type AppDeps } from "../src/app.js";
import { createMemoryKeyStore } from "./_memory-store.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  type AuthTestHarness,
} from "./_auth-setup.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** A key that exists in the store so :key routes resolve without 404 noise. */
const EXISTING_KEY = "test-key-alpha";

/** A fake assessment id used for PATCH /assessments/:id. */
const FAKE_ASSESSMENT_ID = "00000000-0000-0000-0000-000000000001";

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The 4 read routes and their minimal fetch init. */
const READ_ROUTES: Array<{ label: string; path: string; init?: RequestInit }> = [
  { label: "GET /api/lookup", path: "/api/lookup" },
  { label: "GET /api/lookup/:key", path: `/api/lookup/${EXISTING_KEY}` },
  { label: "GET /api/lookup/:key/history", path: `/api/lookup/${EXISTING_KEY}/history` },
  { label: "GET /api/lookup/:key/prompts", path: `/api/lookup/${EXISTING_KEY}/prompts` },
];

/**
 * The 5 write routes and their minimal fetch init.
 * Body content deliberately minimal — we care about the auth layer, not
 * validation, so a valid enough body is fine; when testing non-master we
 * expect the auth rejection before any validation runs anyway.
 */
const WRITE_ROUTES: Array<{ label: string; path: string; init: RequestInit }> = [
  {
    label: "POST /api/lookup/:key",
    path: `/api/lookup/${EXISTING_KEY}`,
    init: {
      method: "POST",
      body: JSON.stringify({ value: "42", confidence: 1 }),
    },
  },
  {
    label: "PATCH /api/lookup/:key",
    path: `/api/lookup/${EXISTING_KEY}`,
    init: {
      method: "PATCH",
      body: JSON.stringify({ halflife_hours: 24 }),
    },
  },
  {
    label: "PATCH /api/lookup/:key/assessments/:id",
    path: `/api/lookup/${EXISTING_KEY}/assessments/${FAKE_ASSESSMENT_ID}`,
    init: {
      method: "PATCH",
      body: JSON.stringify({ is_outlier: false }),
    },
  },
  {
    label: "DELETE /api/lookup/:key",
    path: `/api/lookup/${EXISTING_KEY}`,
    init: { method: "DELETE" },
  },
  {
    label: "POST /api/lookup/:key/assess",
    path: `/api/lookup/${EXISTING_KEY}/assess`,
    init: {
      method: "POST",
      body: JSON.stringify({ prompt: "What is the answer?" }),
    },
  },
];

// ── Suite ─────────────────────────────────────────────────────────────────────

describe("auth matrix for all lookup routes (SPEC §7.3)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(() => {
    h = buildAuthDeps();
    seedStandardKeys(h.sql);

    const store = createMemoryKeyStore();
    // Pre-seed the key so GET /:key routes return 200 not 404/200-with-null
    store.upsertKey({ key: EXISTING_KEY, halflifeHours: null, refreshIntervalHours: null });

    app = createLookupApp({
      ...h.deps,
      store,
    } as unknown as AppDeps);
  });

  // ── READ routes: non-master bearer accepted ─────────────────────────────────

  describe("read routes accept any valid bearer (non-master included)", () => {
    for (const route of READ_ROUTES) {
      it(`non-master owner bearer → not 401/403 on ${route.label}`, async () => {
        const res = await fetchApp(app, route.path, {
          ...route.init,
          headers: bearer(OWNER_BEARER),
        });
        // Must not be an auth rejection — any non-4xx is fine; 200 expected
        // for the four GETs.
        expect(res.status, `${route.label} should accept non-master bearer`).not.toBe(401);
        expect(res.status, `${route.label} should accept non-master bearer`).not.toBe(403);
      });
    }
  });

  // ── READ routes: no-bearer / invalid bearer rejected ───────────────────────

  describe("read routes reject unauthenticated requests (401)", () => {
    for (const route of READ_ROUTES) {
      it(`no bearer → 401 on ${route.label}`, async () => {
        const res = await fetchApp(app, route.path, route.init);
        expect(res.status, `${route.label} should reject missing bearer`).toBe(401);
        expect(await res.json()).toEqual({ error: "Authentication required" });
      });

      it(`invalid bearer → 401 on ${route.label}`, async () => {
        const res = await fetchApp(app, route.path, {
          ...route.init,
          headers: bearer("eqk-not-in-db"),
        });
        expect(res.status, `${route.label} should reject unknown bearer`).toBe(401);
        expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
      });
    }
  });

  // ── WRITE routes: non-master bearer rejected with 403 ──────────────────────

  describe("write routes reject non-master bearer with 403", () => {
    for (const route of WRITE_ROUTES) {
      it(`non-master owner bearer → 403 on ${route.label}`, async () => {
        const res = await fetchApp(app, route.path, {
          ...route.init,
          headers: {
            ...bearer(OWNER_BEARER),
            ...(route.init?.headers ?? {}),
          },
        });
        expect(res.status, `${route.label} should reject non-master bearer`).toBe(403);
        expect(await res.json()).toEqual({ error: "Master key required" });
      });
    }
  });

  // ── WRITE routes: master key reaches handler (non-auth response) ────────────

  describe("write routes accept master key (reach handler, not auth rejection)", () => {
    for (const route of WRITE_ROUTES) {
      it(`master key → not 401/403 on ${route.label}`, async () => {
        const res = await fetchApp(app, route.path, {
          ...route.init,
          headers: {
            ...bearer(MASTER_KEY),
            ...(route.init?.headers ?? {}),
          },
        });
        // Must not be auth-rejected. Handler-level non-auth codes (200, 201,
        // 400, 404, 503) are all acceptable — we're testing the auth boundary.
        expect(res.status, `${route.label} should pass master key through auth`).not.toBe(401);
        expect(res.status, `${route.label} should pass master key through auth`).not.toBe(403);
      });
    }
  });
});
