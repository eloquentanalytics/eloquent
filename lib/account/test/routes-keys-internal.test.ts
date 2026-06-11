/**
 * routes-keys-internal.test.ts — HTTP coverage for SPEC §6.3's service-key
 * management additions (eloquentsurfaces/auth §6.4 counterparts):
 *
 *   DELETE /api/keys/:id     (authenticated; service keys only)
 *   POST   /api/keys/touch   (authenticated + internal gate §5.4)
 *
 * The lib boundary (`lib/api-keys.js`) is fully mocked, same as
 * routes-keys.test.ts. Gate helpers mirror routes-billing.test.ts /
 * unit/internal-gate.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash, createHmac } from "node:crypto";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "spec-id-1@e.co" };
  }),
  createApiKey: vi.fn(),
  listApiKeys: vi.fn(async () => []),
  revokeApiKey: vi.fn(async () => true),
  createServiceKey: vi.fn(),
  listServiceKeys: vi.fn(async () => []),
  // New lib functions under test (src lands after this commit — RED until then).
  revokeServiceKey: vi.fn(async (_db: unknown, keyId: string) => keyId === "key-svc-live"),
  touchLastUsed: vi.fn(async () => {}),
}));

vi.mock("../src/lib/specialists.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/specialists.js")>(
    "../src/lib/specialists.js",
  );
  return {
    ...actual,
    upsertSpecialist: vi.fn(async () => ({
      specialist: { id: "spec-id-1", email: "u@e.co" },
      isNew: false,
    })),
  };
});

import { buildApp, fetchApp } from "./_setup.js";
import * as apiKeysMock from "../src/lib/api-keys.js";

const VALID_BEARER = "eqk-valid-xxx";

// --- Internal-gate helpers (mirror routes-billing.test.ts) -----------------
const ALLOWED_IP = "10.0.0.1";
const ALLOWLIST = "10.0.0.0/24";
const INTERNAL_SECRET = "internal-gate-test-secret-xxxxxxxx";

function canonicalize(method: string, pathWithQuery: string, rawBody: string, tMs: number): string {
  const bodyHash = createHash("sha256").update(rawBody).digest("hex");
  return `${method.toUpperCase()}\n${pathWithQuery}\n${bodyHash}\n${tMs}`;
}
function sign(canonical: string, secret: string = INTERNAL_SECRET): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}
function envWithIp(ip: string): unknown {
  return { incoming: { socket: { remoteAddress: ip } } };
}
function buildAppWithOpenGate(overrides: Parameters<typeof buildApp>[0] = {}) {
  return buildApp({
    internalIpAllowlist: ALLOWLIST,
    internalSecret: INTERNAL_SECRET,
    internalClockSkewSeconds: 60,
    internalTrustProxy: false,
    ...overrides,
  });
}
async function signedPost(
  app: ReturnType<typeof buildApp>,
  path: string,
  body: unknown,
  opts: { bearer?: string | null } = {},
): Promise<Response> {
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const t = Date.now();
  const sig = sign(canonicalize("POST", path, rawBody, t));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Account-Internal-Auth": `t=${t},sig=${sig}`,
  };
  if (opts.bearer !== null) {
    headers.Authorization = `Bearer ${opts.bearer ?? VALID_BEARER}`;
  }
  return app.fetch(
    new Request(`http://localhost:3000${path}`, {
      method: "POST",
      headers,
      body: rawBody || undefined,
    }),
    envWithIp(ALLOWED_IP),
  );
}

describe("DELETE /api/keys/:id (SPEC §6.3 service-key revoke)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys/key-svc-live", { method: "DELETE" });
    expect(res.status).toBe(401);
  });

  it("200 {revoked:true} and forwards the id to revokeServiceKey", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys/key-svc-live", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    const calls = (apiKeysMock.revokeServiceKey as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe("key-svc-live");
  });

  it("404 for unknown / already-revoked / specialist-owned key ids (single collapsed answer)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys/key-not-a-service-key", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Key not found or already revoked" });
  });
});

describe("POST /api/keys/touch (SPEC §6.3 + internal gate §5.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("503 when the internal gate is unconfigured (default test app)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys/touch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key_hash: "ab".repeat(32) }),
    });
    expect(res.status).toBe(503);
  });

  it("403 when the gate is configured but the signature header is missing", async () => {
    const app = buildAppWithOpenGate();
    const res = await app.fetch(
      new Request("http://localhost:3000/api/keys/touch", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key_hash: "ab".repeat(32) }),
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
  });

  it("401 when signed correctly but the bearer layer is absent (gate layers on bearer)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/touch", { key_hash: "ab".repeat(32) }, { bearer: null });
    expect(res.status).toBe(401);
    expect(apiKeysMock.touchLastUsed).not.toHaveBeenCalled();
  });

  it("400 when key_hash is missing or not a string", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/touch", { nope: true });
    expect(res.status).toBe(400);
    expect(apiKeysMock.touchLastUsed).not.toHaveBeenCalled();
  });

  it("200 {touched:true} on the happy path and forwards the hash", async () => {
    const app = buildAppWithOpenGate();
    const hash = "cd".repeat(32);
    const res = await signedPost(app, "/api/keys/touch", { key_hash: hash });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ touched: true });
    const calls = (apiKeysMock.touchLastUsed as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(hash);
  });

  it("200 even for a hash that matches no key (oblivious by design)", async () => {
    // touchLastUsed resolves void regardless; the route must not leak
    // key existence through the status code.
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/touch", { key_hash: "00".repeat(32) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ touched: true });
  });
});
