/**
 * Task 67 — structured event log assertions for the Stripe webhook route.
 *
 * Companion to `test/unit/webhooks.test.ts` (which locks the HTTP/SPEC §6.5
 * behavior). This file injects a recording logger into `createAccountApp` via
 * `AppDeps.logger` and asserts that each meaningful state transition in
 * `routes/webhooks.ts` emits exactly one structured log line with the
 * documented `msg` name and field shape:
 *
 *   - `stripe_webhook_signature_invalid` (warn, 8-char sig_prefix)
 *   - `stripe_webhook_duplicate` (info, NOT preceded by _received)
 *   - `stripe_webhook_received` (info, fires after dedupe insert)
 *   - `stripe_credit_granted` (info, carries amount + currency + ids)
 *
 * Also verifies the redaction rule: no log line carries the raw request body
 * bytes, the webhook secret, or the full Stripe-Signature header.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";
import type Stripe from "stripe";
import type { Logger } from "eloquentsurfaces";

vi.mock("../src/lib/billing.js", () => ({
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
}));

import { createCreditGrant } from "../src/lib/billing.js";
import { buildApp, fetchApp } from "./_setup.js";

const createCreditGrantMock = vi.mocked(createCreditGrant);

// ---------------------------------------------------------------------------
// Recording logger — captures (level, obj, msg) per call.
// ---------------------------------------------------------------------------

interface Captured {
  level: "info" | "warn" | "error";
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
    debug: () => {},
    trace: () => {},
    silent: () => {},
    level: "info",
    child: () => stub,
  };
  return { log: stub as unknown as Logger, events };
}

// ---------------------------------------------------------------------------
// db tagged-template stub (mirrors test/unit/webhooks.test.ts).
// ---------------------------------------------------------------------------

type SqlStep =
  | { kind: "rows"; rows: unknown[] }
  | { kind: "throw"; err: unknown };

function scriptedSql(steps: SqlStep[]): postgres.Sql {
  let i = 0;
  const tag = ((_strings: TemplateStringsArray, ..._values: unknown[]) => {
    if (i >= steps.length) {
      throw new Error(`Unexpected sql call #${i + 1} (no scripted step)`);
    }
    const step = steps[i++];
    if (step.kind === "throw") return Promise.reject(step.err);
    return Promise.resolve(step.rows);
  }) as unknown as postgres.Sql;
  return tag;
}

function fakeStripeWithVerifier(): {
  stripe: Stripe;
  constructEvent: ReturnType<typeof vi.fn>;
} {
  const constructEvent = vi.fn();
  const stripe = { webhooks: { constructEvent } } as unknown as Stripe;
  return { stripe, constructEvent };
}

function fakeCheckoutEvent(opts: {
  id?: string;
  sessionId?: string;
  customer?: string | null;
  amountTotal?: number;
  paymentStatus?: string;
  currency?: string;
} = {}): Stripe.Event {
  return {
    id: opts.id ?? "evt_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: opts.sessionId ?? "cs_test_1",
        payment_status: opts.paymentStatus ?? "paid",
        customer: opts.customer === undefined ? "cus_known" : opts.customer,
        amount_total: opts.amountTotal ?? 1000,
        currency: opts.currency ?? "usd",
      },
    },
  } as unknown as Stripe.Event;
}

// ---------------------------------------------------------------------------
// Test secret bodies. Any log entry containing these bytes is a redaction
// failure — they should never leak into the structured payload.
// ---------------------------------------------------------------------------

const SECRET_BODY = '{"raw":"webhook-payload-bytes-should-not-be-logged"}';
const FULL_SIG = "t=1700000000,v1=deadbeefcafef00ddeadbeefcafef00ddeadbeefcafef00ddeadbeefcafef00d";

function logsContain(events: Captured[], needle: string): boolean {
  return events.some((e) => {
    const blob = JSON.stringify(e.obj);
    return blob.includes(needle) || e.msg.includes(needle);
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Stripe webhook structured events (task 67)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createCreditGrantMock.mockResolvedValue({ granted: true, grantId: "grant-1" });
  });

  it("emits stripe_webhook_signature_invalid with an 8-char sig_prefix on bad signature", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockImplementation(() => {
      throw new Error("No signatures found matching the expected signature");
    });
    const { log, events } = makeRecordingLogger();

    const app = buildApp({
      stripe,
      db: scriptedSql([]),
      logger: log,
    });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Stripe-Signature": FULL_SIG,
      },
      body: SECRET_BODY,
    });

    expect(res.status).toBe(400);
    const sigEvents = events.filter((e) => e.msg === "stripe_webhook_signature_invalid");
    expect(sigEvents).toHaveLength(1);
    const ev = sigEvents[0]!;
    expect(ev.level).toBe("warn");
    expect(typeof ev.obj.sig_prefix).toBe("string");
    expect((ev.obj.sig_prefix as string).length).toBe(8);
    expect(ev.obj.sig_prefix).toBe(FULL_SIG.slice(0, 8));

    // No "received" line — we never made it past signature verification.
    expect(events.find((e) => e.msg === "stripe_webhook_received")).toBeUndefined();
  });

  it("emits stripe_webhook_duplicate (not _received) when processed_events 23505s", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({ id: "evt_dup" }));
    const { log, events } = makeRecordingLogger();

    const uniqueViolation: Error & { code: string } = Object.assign(
      new Error("duplicate key value violates unique constraint"),
      { code: "23505" },
    );
    const app = buildApp({
      stripe,
      db: scriptedSql([{ kind: "throw", err: uniqueViolation }]),
      logger: log,
    });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": FULL_SIG },
      body: SECRET_BODY,
    });

    expect(res.status).toBe(200);
    const dup = events.filter((e) => e.msg === "stripe_webhook_duplicate");
    expect(dup).toHaveLength(1);
    expect(dup[0]!.level).toBe("info");
    expect(dup[0]!.obj).toMatchObject({
      event_id: "evt_dup",
      event_type: "checkout.session.completed",
    });
    // Spec: duplicates are NOT followed by _received — the dedupe insert
    // failed, so we short-circuited before the canonical accept line.
    expect(events.find((e) => e.msg === "stripe_webhook_received")).toBeUndefined();
    expect(createCreditGrantMock).not.toHaveBeenCalled();
  });

  it("emits stripe_webhook_received then stripe_credit_granted on a successful checkout.session.completed", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_happy",
      sessionId: "cs_test_happy",
      customer: "cus_known",
      amountTotal: 2500,
      paymentStatus: "paid",
      currency: "usd",
    }));
    const { log, events } = makeRecordingLogger();

    const db = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [{ id: "spec-id-1" }] }, // SELECT id FROM specialists
    ]);
    const app = buildApp({ stripe, db, serviceFeeRate: 0, logger: log });

    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": FULL_SIG },
      body: SECRET_BODY,
    });

    expect(res.status).toBe(200);

    // The two route-level events fire in this order. Filter to just the
    // webhook-route events (the request logger may also emit `http_request`).
    const routeEvents = events
      .filter((e) => e.msg.startsWith("stripe_"))
      .map((e) => e.msg);
    const receivedIdx = routeEvents.indexOf("stripe_webhook_received");
    const grantedIdx = routeEvents.indexOf("stripe_credit_granted");
    expect(receivedIdx).toBeGreaterThanOrEqual(0);
    expect(grantedIdx).toBeGreaterThan(receivedIdx);

    const granted = events.find((e) => e.msg === "stripe_credit_granted")!;
    expect(granted.level).toBe("info");
    expect(granted.obj).toMatchObject({
      event_id: "evt_happy",
      customer_id: "cus_known",
      specialist_id: "spec-id-1",
      amount_minor_units: 2500,
      currency: "usd",
    });
  });

  it("never logs the raw request body, full signature, or webhook secret", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_redact",
      sessionId: "cs_test_redact",
      customer: "cus_known",
      amountTotal: 1000,
      paymentStatus: "paid",
    }));
    const { log, events } = makeRecordingLogger();

    const db = scriptedSql([
      { kind: "rows", rows: [] },
      { kind: "rows", rows: [{ id: "spec-id-1" }] },
    ]);
    const app = buildApp({ stripe, db, serviceFeeRate: 0, logger: log });

    await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": FULL_SIG },
      body: SECRET_BODY,
    });

    // Raw body must not appear in any log payload.
    expect(logsContain(events, SECRET_BODY)).toBe(false);
    // The 9th+ char of the signature must not appear in any log payload —
    // we only allow the first 8 chars (`sig_prefix`).
    expect(logsContain(events, FULL_SIG)).toBe(false);
    expect(logsContain(events, FULL_SIG.slice(8))).toBe(false);
    // The webhook secret is injected via `_setup.ts` (`whsec_test`) — should
    // never leak into a structured payload either.
    expect(logsContain(events, "whsec_test")).toBe(false);
  });

  it("emits stripe_webhook_dispatch_failed (error) when the credit grant pathway throws", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_fail",
      sessionId: "cs_test_fail",
      customer: "cus_known",
      amountTotal: 1000,
      paymentStatus: "paid",
    }));
    createCreditGrantMock.mockResolvedValueOnce({
      granted: false,
      reason: "sign_mismatch",
    });
    const { log, events } = makeRecordingLogger();

    const db = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [{ id: "spec-id-1" }] }, // SELECT specialists
      { kind: "rows", rows: [] }, // DELETE processed_events (rollback)
    ]);
    const app = buildApp({ stripe, db, serviceFeeRate: 0, logger: log });

    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": FULL_SIG },
      body: SECRET_BODY,
    });
    expect(res.status).toBe(500);

    const fails = events.filter((e) => e.msg === "stripe_webhook_dispatch_failed");
    expect(fails).toHaveLength(1);
    expect(fails[0]!.level).toBe("error");
    expect(fails[0]!.obj).toMatchObject({
      event_id: "evt_fail",
      event_type: "checkout.session.completed",
    });
    expect(fails[0]!.obj.err).toBeDefined();
  });
});
