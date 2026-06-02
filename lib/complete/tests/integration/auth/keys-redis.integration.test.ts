import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Redis from "ioredis";
import { OpenAPIHono } from "@hono/zod-openapi";
import { RedisKeyStore, registerKeyRoutes } from "../../../src/auth/index.js";

const REDIS_URL = process.env.REDIS_URL;
const MASTER = process.env.ELOQUENT_API_KEY ?? "eqk-integration-master";

describe.skipIf(!REDIS_URL)("API keys Redis integration", () => {
  let redis: Redis;
  let store: RedisKeyStore;
  let app: OpenAPIHono;

  beforeAll(() => {
    redis = new Redis(REDIS_URL!);
    store = new RedisKeyStore(redis as any);
    app = new OpenAPIHono();
    registerKeyRoutes(app, { masterKey: MASTER, keyStore: store });
  });

  afterAll(async () => {
    await redis.quit();
  });

  it("issue, list, and revoke a key", async () => {
    const issueRes = await app.request("/v1/admin/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "integration" }),
    });
    expect(issueRes.status).toBe(201);
    const issued = await issueRes.json();
    expect(issued.key).toMatch(/^eqk-/);

    const listRes = await app.request("/v1/admin/keys", {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(listRes.status).toBe(200);
    const listed = await listRes.json();
    expect(listed.keys.some((k: { id: string }) => k.id === issued.id)).toBe(
      true,
    );
    expect(JSON.stringify(listed)).not.toContain(issued.key);

    const revokeRes = await app.request(`/v1/admin/keys/${issued.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(revokeRes.status).toBe(200);
  });
});
