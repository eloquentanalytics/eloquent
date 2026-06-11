/**
 * require-auth.test.ts — SPEC §4.5 soft/hard split.
 *
 * complete mounts the shared createAuthMiddleware in resolve-only mode
 * (required:false) and then a complete-local requireAuth that hard-fails
 * with the OpenAI envelope. requireAuth is built on getAuth(c) and honors
 * complete's documented master-key-unset pass-through: when no master key
 * is configured, /v1/* enforcement is disabled entirely (pre-adoption
 * behavior, preserved).
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import {
  createKeyValidator,
  createAuthMiddleware,
  type Sql,
} from "eloquentsurfaces/auth";
import { requireAuth } from "../../../src/auth/middleware.js";
import { openAiErrorBody } from "../../../src/auth/middleware.js";
import {
  createFakeSql,
  seedStandardKeys,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  UNAUTHORIZED_ENVELOPE,
} from "./_auth-setup.js";

function buildApp(masterKey: string | undefined) {
  const sql = createFakeSql();
  seedStandardKeys(sql);
  const validator = createKeyValidator({
    db: sql as unknown as Sql,
    schema: "account",
    masterKey: masterKey || undefined,
  });
  const app = new Hono();
  app.use(
    "/v1/*",
    createAuthMiddleware(validator, {
      required: false,
      errorBody: openAiErrorBody,
    }),
  );
  app.use("/v1/*", requireAuth(masterKey));
  app.post("/v1/probe", (c) => c.json({ ok: true }));
  return app;
}

describe("requireAuth (SPEC §4.5)", () => {
  describe("master key configured (enforcement on)", () => {
    const app = buildApp(MASTER_KEY);

    it("master key passes", async () => {
      const res = await app.request("/v1/probe", {
        method: "POST",
        headers: bearer(MASTER_KEY),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });

    it("valid issued key passes", async () => {
      const res = await app.request("/v1/probe", {
        method: "POST",
        headers: bearer(OWNER_BEARER),
      });
      expect(res.status).toBe(200);
    });

    it("no bearer → 401 OpenAI envelope", async () => {
      const res = await app.request("/v1/probe", { method: "POST" });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    });

    it("invalid bearer → 401 OpenAI envelope", async () => {
      const res = await app.request("/v1/probe", {
        method: "POST",
        headers: bearer("eqk-nope"),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(UNAUTHORIZED_ENVELOPE);
    });
  });

  describe("master key unset (enforcement disabled — pre-adoption behavior)", () => {
    const app = buildApp(undefined);

    it("a tokenless request passes through requireAuth (no 401)", async () => {
      const res = await app.request("/v1/probe", { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });
  });
});
