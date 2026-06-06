import { describe, it, expect, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerKeyRoutes } from "../../../src/auth/routes.js";
import type { KeyStore, KeyMetadata } from "../../../src/auth/store.js";

const MASTER = "eqk-master-test";

class InMemoryKeyStore implements KeyStore {
  private keys = new Map<string, KeyMetadata & { hash: string }>();
  private idToHash = new Map<string, string>();

  async createKey(opts?: { label?: string }) {
    const { generateKey, hashKey } = await import("../../../src/auth/keys.js");
    const key = generateKey();
    const hash = hashKey(key);
    const id = crypto.randomUUID();
    const now = Date.now();
    const metadata: KeyMetadata = {
      id,
      specialistId: null,
      label: opts?.label ?? "",
      createdAt: now,
      lastUsedAt: null,
      revoked: false,
    };
    this.keys.set(hash, { ...metadata, hash });
    this.idToHash.set(id, hash);
    return { key, metadata };
  }

  async getByHash(hash: string) {
    const entry = this.keys.get(hash);
    if (!entry) return null;
    const { hash: _h, ...meta } = entry;
    return meta;
  }

  async listKeys() {
    return [...this.keys.values()].map(({ hash: _h, ...meta }) => meta);
  }

  async revokeById(id: string) {
    const hash = this.idToHash.get(id);
    if (!hash) return null;
    const entry = this.keys.get(hash);
    if (!entry) return null;
    entry.revoked = true;
    return { ...entry, hash: undefined } as KeyMetadata;
  }

  async touchLastUsed() {}
}

function createTestApp(
  deps: { masterKey?: string; keyStore?: KeyStore } = {},
) {
  const app = new OpenAPIHono();
  registerKeyRoutes(app, {
    masterKey: deps.masterKey ?? MASTER,
    keyStore: deps.keyStore,
  });
  return app;
}

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe("admin key routes", () => {
  let store: InMemoryKeyStore;
  let app: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    store = new InMemoryKeyStore();
    app = createTestApp({ keyStore: store });
  });

  describe("POST /v1/admin/keys", () => {
    it("returns plaintext key once with metadata", async () => {
      const res = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: {
          ...authHeaders(MASTER),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ label: "ci" }),
      });
      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.key).toMatch(/^eqk-/);
      expect(json.label).toBe("ci");
      expect(json.id).toBeTypeOf("string");
      expect(json.createdAt).toBeTypeOf("number");
    });

    it("returns 401 without master key", async () => {
      const res = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(401);
    });

    it("returns 503 without Redis store", async () => {
      const noRedis = createTestApp({ keyStore: undefined });
      const res = await noRedis.request("/v1/admin/keys", {
        method: "POST",
        headers: {
          ...authHeaders(MASTER),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error.message).toMatch(/REDIS_URL/i);
    });
  });

  describe("GET /v1/admin/keys", () => {
    it("lists metadata only, never secrets", async () => {
      const issue = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: {
          ...authHeaders(MASTER),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ label: "listed" }),
      });
      const issued = await issue.json();

      const res = await app.request("/v1/admin/keys", {
        headers: authHeaders(MASTER),
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.keys).toHaveLength(1);
      expect(json.keys[0].label).toBe("listed");
      expect(json.keys[0]).not.toHaveProperty("key");
      expect(JSON.stringify(json)).not.toContain(issued.key);
    });
  });

  describe("DELETE /v1/admin/keys/{id}", () => {
    it("revokes idempotently", async () => {
      const issue = await app.request("/v1/admin/keys", {
        method: "POST",
        headers: {
          ...authHeaders(MASTER),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      const { id } = await issue.json();

      const first = await app.request(`/v1/admin/keys/${id}`, {
        method: "DELETE",
        headers: authHeaders(MASTER),
      });
      expect(first.status).toBe(200);

      const second = await app.request(`/v1/admin/keys/${id}`, {
        method: "DELETE",
        headers: authHeaders(MASTER),
      });
      expect(second.status).toBe(200);
    });

    it("returns 404 for unknown id", async () => {
      const res = await app.request("/v1/admin/keys/unknown-id", {
        method: "DELETE",
        headers: authHeaders(MASTER),
      });
      expect(res.status).toBe(404);
    });
  });
});
