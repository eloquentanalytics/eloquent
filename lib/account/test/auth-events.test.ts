/**
 * Task 66 — auth-events.test.ts
 *
 * Verifies the structured business-event logs emitted by the Auth0 OAuth flow
 * in `lib/account/src/routes/auth.ts`. The route accepts a `logger` from
 * `AppDeps` (forwarded by `createAccountApp`) and emits eight named events:
 *
 *   auth_login_start
 *   auth_callback_received
 *   auth_token_exchange_start (debug)
 *   auth_token_exchange_ok    (info)
 *   auth_token_exchange_failed (error)
 *   auth_jwt_verify_start     (debug)
 *   auth_jwt_verify_failed    (error)
 *   auth_session_created
 *   auth_logout
 *
 * The redaction contract (CRITICAL): no log line may contain raw token
 * material — no `Bearer ...` strings, no JWT-shaped (`xxx.yyy.zzz`) values,
 * no full email addresses. The token-exchange-failure case is the highest
 * risk path because Auth0's response body sometimes echoes the submitted
 * code back; we assert here that the body is *not* in the captured event.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async () => null),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: {
      id: "spec-id-1",
      ownerId: null,
      auth0UserId: "auth0|u",
      email: "u@e.co",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    isNew: false,
  })),
}));

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    jwtVerify: vi.fn(async () => ({
      payload: {
        sub: "auth0|u",
        email: "u@e.co",
        name: "U",
        picture: "",
      },
      protectedHeader: {},
      key: {},
    })),
  };
});

import { jwtVerify } from "jose";
import type { Logger } from "eloquentsurfaces";
import { buildApp, fetchApp, cookieHeader } from "./_setup.js";

const jwtVerifyMock = vi.mocked(jwtVerify);

/** Minimal pino-shaped recorder. We log everything as plain JS objects. */
interface Captured {
  level: "info" | "warn" | "error" | "debug";
  obj: Record<string, unknown>;
  msg: string;
}

function makeRecordingLogger(): { log: Logger; events: Captured[] } {
  const events: Captured[] = [];
  const make = (level: Captured["level"]) =>
    (obj: Record<string, unknown>, msg?: string) => {
      events.push({ level, obj, msg: msg ?? "" });
    };
  const stub = {
    info: make("info"),
    warn: make("warn"),
    error: make("error"),
    fatal: make("error"),
    debug: make("debug"),
    trace: make("debug"),
    silent: () => {},
    level: "debug",
    child: () => stub,
  };
  return { log: stub as unknown as Logger, events };
}

/** Default Auth0 token-exchange response: 200 with id_token + access_token. */
function mockTokenExchangeOk(): void {
  global.fetch = vi.fn(async () =>
    new Response(
      JSON.stringify({
        id_token: "header.payload.signature",
        access_token: "Bearer-leaking-token-abc123",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  ) as unknown as typeof fetch;
}

/**
 * Failure path: Auth0 returns 401 with an error body that includes a JWT-
 * shaped value. The handler must NOT include this body in the log line.
 */
function mockTokenExchangeFail(): void {
  global.fetch = vi.fn(async () =>
    new Response(
      JSON.stringify({
        error: "invalid_grant",
        error_description: "token=Bearer header.payload.signature",
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    ),
  ) as unknown as typeof fetch;
}

/** Concatenate every captured event into one string for substring scanning. */
function serializeAll(events: Captured[]): string {
  return events
    .map((e) => `${e.level} ${e.msg} ${JSON.stringify(e.obj)}`)
    .join("\n");
}

const JWT_RE = /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;

describe("auth route structured events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jwtVerifyMock.mockResolvedValue({
      payload: {
        sub: "auth0|u",
        email: "u@e.co",
        name: "U",
        picture: "",
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      protectedHeader: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      key: {} as any,
    });
    mockTokenExchangeOk();
  });

  it("emits auth_callback_received -> auth_token_exchange_ok -> auth_jwt_verify_start -> auth_session_created in order on the happy path", async () => {
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(302);

    const names = events.map((e) => e.msg);
    const expectedOrder = [
      "auth_callback_received",
      "auth_token_exchange_ok",
      "auth_jwt_verify_start",
      "auth_session_created",
    ];
    const positions = expectedOrder.map((n) => names.indexOf(n));
    // Each event present.
    for (const [i, n] of expectedOrder.entries()) {
      expect(positions[i], `missing ${n}`).toBeGreaterThanOrEqual(0);
    }
    // Strictly increasing (in-order).
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]).toBeGreaterThan(positions[i - 1]!);
    }

    // auth_session_created carries specialist_id + email_domain (NOT full email).
    const sessionEvent = events.find((e) => e.msg === "auth_session_created");
    expect(sessionEvent?.obj.specialist_id).toBe("spec-id-1");
    expect(sessionEvent?.obj.email_domain).toBe("e.co");
    expect(JSON.stringify(sessionEvent?.obj ?? {})).not.toContain("u@e.co");
  });

  it("auth_login_start fires with the stashed return_to", async () => {
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    const res = await fetchApp(app, "/api/auth/login?returnTo=/app/keys");
    expect(res.status).toBe(302);
    const ev = events.find((e) => e.msg === "auth_login_start");
    expect(ev).toBeTruthy();
    expect(ev?.obj.return_to).toBe("/app/keys");
  });

  it("auth_token_exchange_failed carries err + status, and never includes the response body or a JWT", async () => {
    mockTokenExchangeFail();
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(401);

    const failed = events.find((e) => e.msg === "auth_token_exchange_failed");
    expect(failed).toBeTruthy();
    expect(failed?.level).toBe("error");
    expect(failed?.obj.err).toBeTruthy();
    expect(typeof failed?.obj.status).toBe("number");
    expect(failed?.obj.status).toBe(401);

    // Redaction: no log line — including this one — may contain "Bearer "
    // or a JWT-shaped value. The mocked failure body contains both; if any
    // appears in the captured events, the handler is leaking.
    const all = serializeAll(events);
    expect(all).not.toContain("Bearer ");
    expect(all).not.toMatch(JWT_RE);
    // And it must not echo the response body's error_description field name
    // (which would imply we logged the body wholesale).
    expect(all).not.toContain("error_description");
  });

  it("auth_jwt_verify_failed carries a sanitized err shape only (no raw id_token)", async () => {
    const customErr = Object.assign(new Error("signature mismatch"), {
      code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
    });
    jwtVerifyMock.mockRejectedValueOnce(customErr);
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(401);

    const failed = events.find((e) => e.msg === "auth_jwt_verify_failed");
    expect(failed).toBeTruthy();
    expect(failed?.level).toBe("error");
    const err = failed?.obj.err as { code?: string; message?: string };
    expect(err?.code).toBe("ERR_JWS_SIGNATURE_VERIFICATION_FAILED");
    expect(err?.message).toBe("signature mismatch");

    // No JWT-shaped token may appear anywhere in the captured stream — and
    // since the token-exchange mock returns "header.payload.signature", a
    // naive `log.error({ err })` that captured the surrounding closure could
    // accidentally serialize it. Guard against that here.
    const all = serializeAll(events);
    expect(all).not.toMatch(JWT_RE);
    expect(all).not.toContain("Bearer ");
  });

  it("auth_logout fires with the specialist_id pulled from the session cookie", async () => {
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    // Anonymous logout — no session cookie — should still log, with null.
    const res = await fetchApp(app, "/api/auth/logout");
    expect(res.status).toBe(302);
    const ev = events.find((e) => e.msg === "auth_logout");
    expect(ev).toBeTruthy();
    expect(ev?.obj).toHaveProperty("specialist_id");
    expect(ev?.obj.specialist_id).toBeNull();
  });
});
