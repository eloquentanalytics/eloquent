/**
 * auth-whitelist.test.ts — SPEC §5.1 whitelist ACL (STAYS local).
 *
 * The whitelist middleware matches against tail.whitelist, not
 * account.api_keys, so it keeps its own createTailAuthMiddleware. This
 * file pins the two adoption-driven contract points:
 *
 *   1. token hashing now uses eloquentsurfaces/auth `hashKey` and must be
 *      byte-identical to the prior local createHash("sha256") so existing
 *      token_hash rows still match;
 *   2. the master-key comparison follows the module's configured-and-
 *      non-empty rule (auth.md §3.2): an empty/unset ELOQUENT_API_KEY must
 *      NOT match an empty bearer token.
 *
 * Plus the unchanged ACL behaviors: IP-match path, 403 fallback, and the
 * WebSocket token extraction (Sec-WebSocket-Protocol / ?token / ?access_token).
 */

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { hashKey } from "eloquentsurfaces/auth";
import { Hono } from "hono";
import { createTailAuthMiddleware } from "../src/middleware/auth.js";
import {
  createFakeSql,
  type FakeSql,
} from "./_auth-setup.js";

const MASTER_KEY = "eqk-tail-test-master-12345";

/** Mount the ACL middleware over a sentinel /api/tail handler. */
function buildAclApp(db: FakeSql, masterKey: string): Hono {
  const app = new Hono();
  app.use("/api/*", createTailAuthMiddleware(db as unknown as never, masterKey));
  app.get("/api/tail", (c) => {
    const auth = c.get("tailAuth");
    return c.json({ ok: true, method: auth.method, label: auth.label });
  });
  return app;
}

describe("Whitelist ACL — master-key rule (SPEC §5.1, auth.md §3.2)", () => {
  it("master key matches when configured and non-empty", async () => {
    const db = createFakeSql();
    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request("/api/tail", {
      headers: { Authorization: `Bearer ${MASTER_KEY}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { method: string };
    expect(body.method).toBe("master");
    // Master path short-circuits before any DB lookup.
    expect(db.calls).toEqual([]);
  });

  it("empty ELOQUENT_API_KEY must NOT match an empty bearer token (no empty-string equality)", async () => {
    const db = createFakeSql(); // every query returns []
    const app = buildAclApp(db, "");
    // Authorization: "Bearer " with empty token; the prior `token === ""`
    // equality with an empty master would have authorized this.
    const res = await app.request("/api/tail", {
      headers: { Authorization: "Bearer " },
    });
    expect(res.status).toBe(403);
  });

  it("empty ELOQUENT_API_KEY must NOT match a request with no Authorization header", async () => {
    const db = createFakeSql();
    const app = buildAclApp(db, "");
    const res = await app.request("/api/tail");
    expect(res.status).toBe(403);
  });
});

describe("Whitelist ACL — token-hash match uses hashKey (SPEC §5.1)", () => {
  it("hashKey is byte-identical to the prior local createHash sha256", () => {
    const token = "eqk-some-dedicated-tail-token";
    const legacy = createHash("sha256").update(token).digest("hex");
    expect(hashKey(token)).toBe(legacy);
  });

  it("a token whose hashKey matches an active token row authorizes", async () => {
    const token = "eqk-dedicated-tail-token-abc";
    const db = createFakeSql();
    db.onQuery("auth_type = 'token'", (values) => {
      // The middleware must bind the hashKey of the token, not a raw token.
      return values.includes(hashKey(token))
        ? [
            {
              id: "wl-1",
              label: "ci-runner",
              scopes: { services: "*", level: "debug" },
              is_active: true,
              expires_at: null,
            },
          ]
        : [];
    });

    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request("/api/tail", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { method: string; label: string };
    expect(body.method).toBe("token");
    expect(body.label).toBe("ci-runner");

    const tokenCall = db.calls.find((c) => c.text.includes("auth_type = 'token'"));
    expect(tokenCall?.values).toContain(hashKey(token));
    // The raw token must never be bound into the query.
    expect(tokenCall?.values).not.toContain(token);
  });

  it("an unknown token falls through to 403 when neither token nor IP matches", async () => {
    const db = createFakeSql(); // all queries empty
    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request("/api/tail", {
      headers: { Authorization: "Bearer eqk-not-on-the-list" },
    });
    expect(res.status).toBe(403);
  });
});

describe("Whitelist ACL — IP match + WS token extraction (SPEC §5.1)", () => {
  it("authorizes via the IP path when an ip row matches the caller", async () => {
    const db = createFakeSql();
    db.onQuery("auth_type = 'ip'", (values) =>
      values.includes("203.0.113.9")
        ? [
            {
              id: "wl-ip-1",
              label: "owner-auto:203.0.113.9",
              scopes: { services: "*", level: "debug" },
              is_active: true,
              expires_at: new Date(Date.now() + 60_000),
            },
          ]
        : [],
    );

    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request("/api/tail", {
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { method: string };
    expect(body.method).toBe("ip");
  });

  it("extracts the bearer token from Sec-WebSocket-Protocol: bearer-<token>", async () => {
    const token = "eqk-ws-protocol-token";
    const db = createFakeSql();
    db.onQuery("auth_type = 'token'", (values) =>
      values.includes(hashKey(token))
        ? [
            {
              id: "wl-ws",
              label: "ws-client",
              scopes: { services: "*", level: "debug" },
              is_active: true,
              expires_at: null,
            },
          ]
        : [],
    );

    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request("/api/tail", {
      headers: { "sec-websocket-protocol": `bearer-${token}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { method: string }).method).toBe("token");
  });

  it("extracts the master key from the ?token= query param (browser WS fallback)", async () => {
    const db = createFakeSql();
    const app = buildAclApp(db, MASTER_KEY);
    const res = await app.request(`/api/tail?token=${MASTER_KEY}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { method: string }).method).toBe("master");
  });
});
