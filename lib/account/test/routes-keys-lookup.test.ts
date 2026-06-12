/**
 * routes-keys-lookup.test.ts — HTTP coverage for SPEC §6.3's
 * service-to-service key-validation endpoint:
 *
 *   POST /api/keys/lookup   (authenticated + internal gate §5.4)
 *
 * This is the single endpoint that makes account the sole owner of
 * API-key validation. On a hit it returns the validation verdict the
 * surfaces createKeyValidator derives from its direct SELECT today
 * ({valid, specialistId, email, isOwner, keyId, keyPrefix}) AND performs
 * the §5.2 step-7 fire-and-forget last_used_at touch itself. On a miss it
 * returns 404 {valid:false} — distinguishable from the caller's own auth
 * failing (401 bearer / 403 internal gate).
 *
 * The lib boundary (`lib/api-keys.js`) is fully mocked, same as
 * routes-keys-internal.test.ts. The route's *caller-auth* path uses
 * `lookupApiKey` (the bearer middleware); the route *body* uses the new
 * `validateApiKey` detailed lookup — they are mocked independently so a
 * valid caller can present a key that the verdict rejects.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash, createHmac } from "node:crypto";

vi.mock("../src/lib/api-keys.js", () => ({
  // Caller-auth (bearer middleware) — recognizes the caller's own key.
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "caller-spec", email: "caller@e.co" };
  }),
  createApiKey: vi.fn(),
  listApiKeys: vi.fn(async () => []),
  revokeApiKey: vi.fn(async () => true),
  createServiceKey: vi.fn(),
  listServiceKeys: vi.fn(async () => []),
  revokeServiceKey: vi.fn(async () => true),
  touchLastUsed: vi.fn(async () => {}),
  // New detailed-validation lib function under test (src lands after this
  // commit — RED until then). Returns the rich verdict for the looked-up
  // key, or null on any rejection. "eqk-target-good" is the only hit.
  validateApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (token === "eqk-target-good") {
      return {
        specialistId: "target-spec",
        email: "target@e.co",
        isOwner: true,
        keyId: "key-uuid-1",
        keyPrefix: "eqk-tar",
      };
    }
    if (token === "eqk-target-service") {
      // Service key: no specialist, not an owner.
      return {
        specialistId: null,
        email: null,
        isOwner: false,
        keyId: "key-uuid-2",
        keyPrefix: "eqk-svc",
      };
    }
    return null;
  }),
}));

import { buildApp, fetchApp } from "./_setup.js";
import * as apiKeysMock from "../src/lib/api-keys.js";

const VALID_BEARER = "eqk-valid-xxx";

// --- Internal-gate helpers (mirror routes-keys-internal.test.ts) -----------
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

describe("POST /api/keys/lookup (SPEC §6.3 + internal gate §5.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  // --- Caller-auth gating (the calling service's own auth) -----------------

  it("503 when the internal gate is unconfigured (default test app)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys/lookup", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: "eqk-target-good" }),
    });
    expect(res.status).toBe(503);
    expect(apiKeysMock.validateApiKey).not.toHaveBeenCalled();
  });

  it("403 when the gate is configured but the signature header is missing", async () => {
    const app = buildAppWithOpenGate();
    const res = await app.fetch(
      new Request("http://localhost:3000/api/keys/lookup", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: "eqk-target-good" }),
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(apiKeysMock.validateApiKey).not.toHaveBeenCalled();
  });

  it("401 when signed correctly but the bearer layer is absent (gate layers on bearer)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-good" }, { bearer: null });
    expect(res.status).toBe(401);
    expect(apiKeysMock.validateApiKey).not.toHaveBeenCalled();
  });

  // --- Body validation -----------------------------------------------------

  it("400 when key is missing or not a string", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { nope: true });
    expect(res.status).toBe(400);
    expect(apiKeysMock.validateApiKey).not.toHaveBeenCalled();

    const res2 = await signedPost(app, "/api/keys/lookup", { key: 123 });
    expect(res2.status).toBe(400);
  });

  // --- Hit -----------------------------------------------------------------

  it("200 hit: returns the full verdict and forwards the plaintext key to validateApiKey", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-good" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      valid: true,
      specialistId: "target-spec",
      email: "target@e.co",
      isOwner: true,
      keyId: "key-uuid-1",
      keyPrefix: "eqk-tar",
    });
    const calls = (apiKeysMock.validateApiKey as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    // Forwards the *plaintext* key (not a hash) so account owns hashing.
    expect(calls[0][1]).toBe("eqk-target-good");
  });

  it("200 hit for a service key: specialistId/email null, isOwner false", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-service" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      valid: true,
      specialistId: null,
      email: null,
      isOwner: false,
      keyId: "key-uuid-2",
      keyPrefix: "eqk-svc",
    });
  });

  it("does not echo isMaster or method (caller-side concerns, not key properties)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-good" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("isMaster");
    expect(body).not.toHaveProperty("method");
  });

  // --- Miss ----------------------------------------------------------------

  it("404 {valid:false} when the looked-up key is rejected (collapsed reason)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-revoked" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ valid: false });
    // The lookup was attempted (this is a verdict, not a caller-auth failure).
    const calls = (apiKeysMock.validateApiKey as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe("eqk-target-revoked");
  });

  it("404 (looked-up key invalid) is distinguishable from 401 (caller's own bearer invalid)", async () => {
    const app = buildAppWithOpenGate();
    // Caller presents a bearer the middleware rejects -> 401, route body never runs.
    const res401 = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-good" }, {
      bearer: "eqk-not-recognized",
    });
    expect(res401.status).toBe(401);
    expect(apiKeysMock.validateApiKey).not.toHaveBeenCalled();

    // Valid caller, but the looked-up key is bad -> 404, route body did run.
    const res404 = await signedPost(app, "/api/keys/lookup", { key: "eqk-target-bad" });
    expect(res404.status).toBe(404);
    expect(apiKeysMock.validateApiKey).toHaveBeenCalledTimes(1);
  });
});
