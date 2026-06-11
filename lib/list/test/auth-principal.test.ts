/**
 * auth-principal.test.ts — SPEC §8 + auth.md §7 principal bridging.
 *
 * The surfaces mount passes principalFromAuth as resolvePrincipal, so a
 * request resolved by the list auth middleware must bridge to the surfaces
 * Principal: specialist → agent, master → "master", nothing → anonymous.
 * Composed with the real middleware in resolve-only mode (the mount's
 * principal resolution must not 401 public surfaces).
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  createKeyValidator,
  createAuthMiddleware,
  principalFromAuth,
  type Sql,
} from "eloquentsurfaces/auth";
import {
  createFakeSql,
  seedStandardKeys,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  TEST_OWNER_ID,
} from "./_auth-setup.js";

describe("principal bridging (SPEC §8 + auth.md §7)", () => {
  let app: Hono;

  beforeEach(() => {
    const sql = createFakeSql();
    seedStandardKeys(sql);
    const validator = createKeyValidator({
      db: sql as unknown as Sql,
      schema: "account",
      masterKey: MASTER_KEY,
    });
    app = new Hono();
    app.use("*", createAuthMiddleware(validator, { required: false }));
    app.get("/principal", (c) => c.json(principalFromAuth(c)));
  });

  it("specialist bearer → {kind: agent, id: <specialistId>}", async () => {
    const res = await fetchApp(app, "/principal", {
      headers: bearer(OWNER_BEARER),
    });
    expect(await res.json()).toEqual({ kind: "agent", id: TEST_OWNER_ID });
  });

  it("master key → {kind: agent, id: master}", async () => {
    const res = await fetchApp(app, "/principal", {
      headers: bearer(MASTER_KEY),
    });
    expect(await res.json()).toEqual({ kind: "agent", id: "master" });
  });

  it("no auth → {kind: anonymous}", async () => {
    const res = await fetchApp(app, "/principal");
    expect(await res.json()).toEqual({ kind: "anonymous" });
  });
});
