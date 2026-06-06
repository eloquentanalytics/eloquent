/**
 * Unit tests for `lib/account/src/middleware/internal-gate.ts` (SPEC §5.4).
 *
 * Each `it(...)` exercises the gate via a minimal hand-built Hono app rather
 * than going through `createAccountApp` — the production app pulls the full
 * bearer middleware and gated routes that we don't need to reason about here.
 *
 * The middleware resolves the caller's IP from either the `X-Forwarded-For`
 * header (when `trustProxy: true`) or the underlying Node `IncomingMessage`
 * socket (when `trustProxy: false`). `app.fetch(req, env)` accepts a second
 * `env` arg, so we drive the socket-IP path by passing a synthetic env that
 * carries `incoming.socket.remoteAddress`.
 *
 * Canonical-string signing (`<METHOD>\n<path>\nsha256-hex(rawBody)\n<t>`) is
 * inlined as a local helper using `node:crypto` so the test file is
 * self-contained — `_setup.ts` is not extended.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Hono } from "hono";
import { createHash, createHmac } from "node:crypto";
import { createInternalGate, type InternalGateOpts } from "../../src/middleware/internal-gate.js";

const ALLOWED_IP = "10.0.0.1";
const ALLOWLIST = "10.0.0.0/24";
const SECRET = "internal-secret-test-fixture";

/** Build a small Hono app that mounts the gate in front of a 200 echo route. */
function makeApp(opts: Partial<InternalGateOpts> = {}): Hono {
  const gate = createInternalGate({
    ipAllowlist: ALLOWLIST,
    secret: SECRET,
    clockSkewSeconds: 60,
    trustProxy: false,
    ...opts,
  });
  const app = new Hono();
  app.use("/api/internal/test", gate);
  app.all("/api/internal/test", (c) => c.json({ ok: true }));
  return app;
}

/** Synthetic Node-style env that the gate reads when `trustProxy: false`. */
function envWithIp(ip: string): unknown {
  return { incoming: { socket: { remoteAddress: ip } } };
}

/** Recreate the canonical string the middleware signs. */
function canonicalize(
  method: string,
  pathWithQuery: string,
  rawBody: string,
  tMs: number,
): string {
  const bodyHash = createHash("sha256").update(rawBody).digest("hex");
  return `${method.toUpperCase()}\n${pathWithQuery}\n${bodyHash}\n${tMs}`;
}

/** Sign a canonical string with the test secret (lower-case hex). */
function sign(canonical: string, secret: string = SECRET): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

/** Assemble the `X-Account-Internal-Auth` value. */
function authHeader(t: number, sig: string): string {
  return `t=${t},sig=${sig}`;
}

describe("internal-gate middleware (SPEC §5.4)", () => {
  // Suppress the warn-level structured deny logs that the gate emits — they
  // make the test runner output noisy and we assert the behavior, not the
  // log line itself.
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("returns 503 when ipAllowlist is empty, regardless of source IP / signature", async () => {
    const app = makeApp({ ipAllowlist: "" });
    const now = Date.now();
    const canonical = canonicalize("POST", "/api/internal/test", "", now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, sign(canonical)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Internal gate not configured" });
  });

  it("returns 503 when secret is empty, regardless of source IP / signature", async () => {
    const app = makeApp({ secret: "" });
    const now = Date.now();
    // Sign with the configured-but-empty secret — should still be irrelevant.
    const canonical = canonicalize("POST", "/api/internal/test", "", now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, sign(canonical, "anything")) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Internal gate not configured" });
  });

  it("returns 403 when source IP is outside the CIDR allowlist", async () => {
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", { method: "POST" }),
      envWithIp("192.168.1.5"),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: source IP not permitted" });
  });

  it("returns 403 when no source IP can be resolved (no env, trustProxy=false)", async () => {
    // Both branches of resolveSourceIp return "" — empty IP is not in any CIDR.
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", { method: "POST" }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: source IP not permitted" });
  });

  it("returns 403 when the X-Account-Internal-Auth header is missing", async () => {
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", { method: "POST" }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: missing signature" });
  });

  it("returns 403 when the signature header is malformed (no key=value pairs)", async () => {
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": "totally-bogus" },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: missing signature" });
  });

  it("returns 403 when the signature header is missing required fields (only t=, no sig=)", async () => {
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": `t=${Date.now()}` },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: missing signature" });
  });

  it("returns 403 when the sig value is not hex", async () => {
    const app = makeApp();
    const now = Date.now();
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": `t=${now},sig=not-hex-at-all!!` },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: missing signature" });
  });

  it("returns 403 when the timestamp is older than clockSkewSeconds", async () => {
    const app = makeApp({ clockSkewSeconds: 30 });
    // 5 minutes ago — far outside a 30s window.
    const stale = Date.now() - 5 * 60 * 1000;
    const canonical = canonicalize("POST", "/api/internal/test", "", stale);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(stale, sign(canonical)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: stale signature" });
  });

  it("returns 403 when the timestamp is too far in the future", async () => {
    const app = makeApp({ clockSkewSeconds: 30 });
    const future = Date.now() + 5 * 60 * 1000;
    const canonical = canonicalize("POST", "/api/internal/test", "", future);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(future, sign(canonical)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: stale signature" });
  });

  it("returns 403 when the HMAC was signed with a different secret", async () => {
    const app = makeApp();
    const now = Date.now();
    const canonical = canonicalize("POST", "/api/internal/test", "", now);
    const wrongSig = sign(canonical, "the-wrong-secret");
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, wrongSig) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: bad signature" });
  });

  it("returns 403 when the HMAC is over the wrong canonical (method mismatch)", async () => {
    const app = makeApp();
    const now = Date.now();
    // Sign a GET canonical but actually send POST — server-side canonical
    // differs and the hex-equal check fails.
    const canonicalWrong = canonicalize("GET", "/api/internal/test", "", now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, sign(canonicalWrong)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Internal gate: bad signature" });
  });

  it("happy path: valid IP + valid HMAC over the canonical string calls next()", async () => {
    const app = makeApp();
    const now = Date.now();
    const body = JSON.stringify({ hello: "world" });
    const canonical = canonicalize("POST", "/api/internal/test", body, now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Account-Internal-Auth": authHeader(now, sign(canonical)),
        },
        body,
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("happy path: empty body hashes as sha256('') and passes the gate", async () => {
    const app = makeApp();
    const now = Date.now();
    const canonical = canonicalize("POST", "/api/internal/test", "", now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, sign(canonical)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(200);
  });

  it("happy path: canonical path includes the query string", async () => {
    const app = makeApp();
    const now = Date.now();
    // Sign the path-with-query exactly as the middleware constructs it.
    const canonical = canonicalize("POST", "/api/internal/test?foo=1&bar=2", "", now);
    const res = await app.fetch(
      new Request("http://localhost/api/internal/test?foo=1&bar=2", {
        method: "POST",
        headers: { "X-Account-Internal-Auth": authHeader(now, sign(canonical)) },
      }),
      envWithIp(ALLOWED_IP),
    );
    expect(res.status).toBe(200);
  });

  describe("trustProxy", () => {
    it("trustProxy=true: source IP is read from X-Forwarded-For (right-most entry)", async () => {
      const app = makeApp({ trustProxy: true });
      const now = Date.now();
      const canonical = canonicalize("POST", "/api/internal/test", "", now);
      // Multiple XFF entries — the gate must pick the right-most one, which
      // here is the allowed 10.0.0.1.
      const res = await app.fetch(
        new Request("http://localhost/api/internal/test", {
          method: "POST",
          headers: {
            "X-Forwarded-For": `8.8.8.8, ${ALLOWED_IP}`,
            "X-Account-Internal-Auth": authHeader(now, sign(canonical)),
          },
        }),
        // No env IP supplied — must come from XFF.
      );
      expect(res.status).toBe(200);
    });

    it("trustProxy=true: 403 when the right-most XFF entry is outside the allowlist", async () => {
      const app = makeApp({ trustProxy: true });
      const res = await app.fetch(
        new Request("http://localhost/api/internal/test", {
          method: "POST",
          headers: { "X-Forwarded-For": `${ALLOWED_IP}, 9.9.9.9` },
        }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "Internal gate: source IP not permitted" });
    });

    it("trustProxy=false: X-Forwarded-For is ignored; the env socket IP wins", async () => {
      const app = makeApp({ trustProxy: false });
      // XFF claims a non-allowed IP, but the socket peer (allowed) is what
      // the gate must read.
      const now = Date.now();
      const canonical = canonicalize("POST", "/api/internal/test", "", now);
      const res = await app.fetch(
        new Request("http://localhost/api/internal/test", {
          method: "POST",
          headers: {
            "X-Forwarded-For": "9.9.9.9",
            "X-Account-Internal-Auth": authHeader(now, sign(canonical)),
          },
        }),
        envWithIp(ALLOWED_IP),
      );
      expect(res.status).toBe(200);
    });

    it("trustProxy=false: an allowed IP in XFF is NOT enough on its own", async () => {
      const app = makeApp({ trustProxy: false });
      const res = await app.fetch(
        new Request("http://localhost/api/internal/test", {
          method: "POST",
          headers: { "X-Forwarded-For": ALLOWED_IP },
        }),
        envWithIp("9.9.9.9"),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "Internal gate: source IP not permitted" });
    });
  });
});
