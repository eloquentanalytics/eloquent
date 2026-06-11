/**
 * routes.test.ts — SPEC §5.11 admin key routes on the shared AccountClient.
 *
 *   POST   /v1/admin/keys      → AccountClient.createServiceKey (201)
 *   GET    /v1/admin/keys      → AccountClient.listServiceKeys  (200)
 *   DELETE /v1/admin/keys/{id} → AccountClient.deleteKey, then validator
 *                                .clearCache(); 404 from account → 404
 *
 * Master-key gate: 503 when ELOQUENT_API_KEY unset, 401 for a non-master
 * bearer, master passes. Secrets never appear in list responses.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerKeyRoutes } from "../../../src/auth/routes.js";
import {
  makeFakeSharedAccountClient,
  type FakeSharedAccountClient,
} from "./_auth-setup.js";

const MASTER = "eqk-master-test";

interface FakeValidator {
  clearCacheCalls: number;
  clearCache(): void;
}

function makeFakeValidator(): FakeValidator {
  const v: FakeValidator = {
    clearCacheCalls: 0,
    clearCache() {
      v.clearCacheCalls++;
    },
  };
  return v;
}

function createTestApp(deps: {
  masterKey?: string;
  accountClient?: FakeSharedAccountClient;
  validator?: FakeValidator;
}) {
  const app = new OpenAPIHono();
  registerKeyRoutes(app, {
    masterKey: deps.masterKey,
    accountClient: deps.accountClient as never,
    validator: deps.validator as never,
  });
  return app;
}

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe("admin key routes (SPEC §5.11)", () => {
  let client: FakeSharedAccountClient;
  let validator: FakeValidator;
  let app: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    client = makeFakeSharedAccountClient();
    validator = makeFakeValidator();
    app = createTestApp({ masterKey: MASTER, accountClient: client, validator });
  });

  describe("POST /v1/admin/keys", () => {
    it("delegates to AccountClient.createServiceKey and returns the plaintext once", async () => {
      client.createResult = {
        id: "00000000-0000-0000-0000-0000000000aa",
        key: "eqk-issued-secret-token",
        label: "ci",
        created_at: "2026-06-11T00:00:00.000Z",
      };
      const res = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: { ...authHeaders(MASTER), "Content-Type": "application/json" },
        body: JSON.stringify({ label: "ci" }),
      });
      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.key).toBe("eqk-issued-secret-token");
      expect(json.id).toBe("00000000-0000-0000-0000-0000000000aa");
      expect(json.label).toBe("ci");
      expect(client.createCalls).toHaveLength(1);
      expect(client.createCalls[0]).toMatchObject({ label: "ci" });
    });

    it("returns 401 without the master key", async () => {
      const res = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(401);
      expect(client.createCalls).toHaveLength(0);
    });

    it("returns 401 for a non-master bearer", async () => {
      const res = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: { ...authHeaders("eqk-not-master"), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(401);
      expect(client.createCalls).toHaveLength(0);
    });

    it("returns 503 when key management (master key) is unconfigured", async () => {
      const noMaster = createTestApp({
        masterKey: undefined,
        accountClient: client,
        validator,
      });
      const res = await noMaster.request("/v1/admin/keys", {
        method: "POST",
        headers: { ...authHeaders(MASTER), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(503);
    });

    it("returns 503 when the AccountClient is unavailable", async () => {
      const noClient = createTestApp({ masterKey: MASTER, validator });
      const res = await noClient.request("/v1/admin/keys", {
        method: "POST",
        headers: { ...authHeaders(MASTER), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(503);
    });
  });

  describe("GET /v1/admin/keys", () => {
    it("lists metadata only, never secrets", async () => {
      client.listResult = [
        {
          id: "00000000-0000-0000-0000-0000000000bb",
          label: "listed",
          specialist_id: null,
          created_at: "2026-06-11T00:00:00.000Z",
          last_used_at: null,
          revoked_at: null,
          expires_at: null,
        },
      ];
      const res = await app.request("/v1/admin/keys", {
        headers: authHeaders(MASTER),
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.keys).toHaveLength(1);
      expect(json.keys[0].label).toBe("listed");
      expect(json.keys[0]).not.toHaveProperty("key");
      expect(JSON.stringify(json)).not.toContain("eqk-");
      expect(client.listCalls).toBe(1);
    });
  });

  describe("DELETE /v1/admin/keys/{id}", () => {
    it("delegates to AccountClient.deleteKey and clears the validator cache", async () => {
      client.deleteResult = {
        id: "00000000-0000-0000-0000-0000000000cc",
        revoked_at: "2026-06-11T00:00:01.000Z",
      };
      const res = await app.request(
        "/v1/admin/keys/00000000-0000-0000-0000-0000000000cc",
        { method: "DELETE", headers: authHeaders(MASTER) },
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.revoked).toBe(true);
      expect(client.deleteCalls).toEqual([
        "00000000-0000-0000-0000-0000000000cc",
      ]);
      expect(validator.clearCacheCalls).toBe(1);
    });

    it("returns 404 when account reports the key was not found", async () => {
      client.deleteResult = null;
      const res = await app.request("/v1/admin/keys/missing-id", {
        method: "DELETE",
        headers: authHeaders(MASTER),
      });
      expect(res.status).toBe(404);
      expect(client.deleteCalls).toEqual(["missing-id"]);
      // Cache is not cleared on a 404 (nothing was revoked).
      expect(validator.clearCacheCalls).toBe(0);
    });

    it("returns 401 for a non-master bearer", async () => {
      const res = await app.request("/v1/admin/keys/some-id", {
        method: "DELETE",
        headers: authHeaders("eqk-not-master"),
      });
      expect(res.status).toBe(401);
      expect(client.deleteCalls).toHaveLength(0);
    });
  });
});
