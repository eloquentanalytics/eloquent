/**
 * Unit tests for `lib/account/src/routes/webhooks.ts` (SPEC §6.5).
 *
 * The handler is exercised at the HTTP level via `buildApp` from `_setup.ts`
 * with an overridden Stripe SDK whose `webhooks.constructEvent` is a Vitest
 * mock. We don't need a real signed payload — the verifier is stubbed end to
 * end.
 *
 * The db is also overridden with a sequenced tagged-template stub so the
 * handler's direct SQL calls (`INSERT INTO processed_events`,
 * `SELECT id FROM specialists`, `DELETE FROM processed_events`) all return
 * deterministic results. `createCreditGrant` is mocked at the module level so
 * we never reach the real billing implementation.
 *
 * Covered SPEC clauses:
 *   §6.5 step 1 — missing `stripe-signature` -> 400.
 *   §6.5 step 3 — signature verification failure -> 400.
 *   §6.5 step 4 — duplicate event (UNIQUE 23505) -> 200 `{received: true}`.
 *   §6.5 step 5 — `checkout.session.completed` happy path: customer resolved
 *                 via `stripe_customer_id`, `createCreditGrant` called with
 *                 `category="paid"`, `source="checkout"`,
 *                 `idempotencyKey = session.id`.
 *   §6.5 step 5 — unknown Stripe customer: 200 `{received: true}` and no
 *                 grant is created.
 *   §6.5 step 5 — non-idempotency grant failure: handler rolls back the
 *                 `processed_events` row by issuing a DELETE so the next
 *                 webhook delivery can retry, and responds 500.
 *   §6.5 default branch — unhandled event type returns 200 `{received: true}`
 *                 without ever calling `createCreditGrant`.
 *
 * Anything that contradicts §6.5 / §7.4 is flagged in the task report, not
 * "fixed" in the test — we match the source as-is and surface the gap.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";
import type Stripe from "stripe";

// `../../src/lib/billing.js` is the path the route imports
// (`../lib/billing.js` resolves to the same module). Mock it so the handler
// never touches the real createCreditGrant.
vi.mock("../../src/lib/billing.js", () => ({
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
}));

// The handler does not actually import the specialists lib — it does the
// `SELECT id FROM specialists WHERE stripe_customer_id = ...` lookup
// inline. We still install the mock per the task brief so anything imported
// transitively can't reach the real implementation.
vi.mock("../../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(),
  resolveBillingRoot: vi.fn(),
  rowToSpecialist: vi.fn(),
}));

import { createCreditGrant } from "../../src/lib/billing.js";
import { buildApp, fetchApp } from "../_setup.js";

const createCreditGrantMock = vi.mocked(createCreditGrant);

// ---------------------------------------------------------------------------
// db tagged-template stub
// ---------------------------------------------------------------------------

/**
 * A scripted tagged-template stub for `postgres.Sql`. Each entry is consumed
 * in order: a function lets you inspect the strings/values, return a result
 * (rows array) or throw (e.g. a fake 23505 unique violation).
 */
type SqlStep =
  | { kind: "rows"; rows: unknown[] }
  | { kind: "throw"; err: unknown }
  | { kind: "fn"; fn: (strings: TemplateStringsArray, values: unknown[]) => unknown[] | Promise<unknown[]> };

interface SqlCall {
  strings: readonly string[];
  values: unknown[];
}

interface ScriptedSql {
  sql: postgres.Sql;
  calls: SqlCall[];
}

function scriptedSql(steps: SqlStep[]): ScriptedSql {
  const calls: SqlCall[] = [];
  let i = 0;
  const tag = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ strings: [...strings], values });
    if (i >= steps.length) {
      throw new Error(
        `Unexpected sql call #${i + 1}: ${strings.join("?")} (no scripted step)`,
      );
    }
    const step = steps[i++];
    if (step.kind === "throw") return Promise.reject(step.err);
    if (step.kind === "rows") return Promise.resolve(step.rows);
    return Promise.resolve(step.fn(strings, values));
  }) as unknown as postgres.Sql;
  return { sql: tag, calls };
}

/** Build a fake Stripe whose `webhooks.constructEvent` is a Vitest mock. */
function fakeStripeWithVerifier(): { stripe: Stripe; constructEvent: ReturnType<typeof vi.fn> } {
  const constructEvent = vi.fn();
  const stripe = {
    webhooks: { constructEvent },
  } as unknown as Stripe;
  return { stripe, constructEvent };
}

/** Helpful factory for a Stripe.Event-ish object. The handler only reads the
 *  `id`, `type`, and `data.object` fields so we keep it minimal. */
function fakeCheckoutEvent(opts: {
  id?: string;
  paymentStatus?: string;
  customer?: string | null;
  amountTotal?: number;
  sessionId?: string;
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
      },
    },
  } as unknown as Stripe.Event;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Stripe webhook route (§6.5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset default behavior — happy path returns granted: true.
    createCreditGrantMock.mockResolvedValue({ granted: true, grantId: "grant-1" });
  });

  it("returns 400 when the stripe-signature header is missing", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    const { sql: db } = scriptedSql([]);

    const app = buildApp({ stripe, db });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anything: true }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing stripe-signature header" });
    expect(constructEvent).not.toHaveBeenCalled();
    expect(createCreditGrantMock).not.toHaveBeenCalled();
  });

  it("returns 400 when constructEvent throws (bad signature)", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockImplementation(() => {
      throw new Error("No signatures found matching the expected signature");
    });
    const { sql: db } = scriptedSql([]);

    const app = buildApp({ stripe, db });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Stripe-Signature": "t=1,v1=bad",
      },
      body: '{"id":"evt_1"}',
    });

    expect(res.status).toBe(400);
    // Source returns `{ error: "Invalid signature" }`, NOT
    // `"Webhook signature verification failed"` — we match the route.
    expect(await res.json()).toEqual({ error: "Invalid signature" });
    expect(constructEvent).toHaveBeenCalledTimes(1);
    // constructEvent receives (rawBody, sig, secret).
    expect(constructEvent.mock.calls[0][1]).toBe("t=1,v1=bad");
    expect(constructEvent.mock.calls[0][2]).toBe("whsec_test");
    expect(createCreditGrantMock).not.toHaveBeenCalled();
  });

  it("returns 200 {received: true} for an unhandled event type and never grants credit", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue({
      id: "evt_other",
      type: "customer.created",
      data: { object: { id: "cus_x" } },
    } as unknown as Stripe.Event);

    // The handler only does the processed_events INSERT for this event type.
    const { sql: db, calls } = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
    ]);

    const app = buildApp({ stripe, db });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: '{"id":"evt_other","type":"customer.created"}',
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(createCreditGrantMock).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    // First call is the processed_events insert — verify the event id was
    // captured.
    expect(calls[0].values).toContain("evt_other");
    expect(calls[0].values).toContain("customer.created");
  });

  it("returns 200 {received: true} when the event is a duplicate (processed_events 23505)", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({ id: "evt_dup" }));

    // Simulate the UNIQUE constraint violation on processed_events.event_id.
    const uniqueViolation: Error & { code: string } = Object.assign(
      new Error("duplicate key value violates unique constraint"),
      { code: "23505" },
    );
    const { sql: db, calls } = scriptedSql([
      { kind: "throw", err: uniqueViolation }, // INSERT processed_events -> 23505
    ]);

    const app = buildApp({ stripe, db });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    // FLAG: SPEC §6.5 step 4 and the source both return `{received: true}` —
    // there is no `deduplicated: true` flag. We match the source.
    expect(await res.json()).toEqual({ received: true });
    expect(createCreditGrantMock).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it("checkout.session.completed happy path resolves the specialist and grants credit", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_happy",
      sessionId: "cs_test_happy",
      customer: "cus_known",
      amountTotal: 1000,
      paymentStatus: "paid",
    }));

    const { sql: db, calls } = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [{ id: "spec-id-1" }] }, // SELECT id FROM specialists
    ]);

    const app = buildApp({
      stripe,
      db,
      serviceFeeRate: 0, // keeps credit_amount_cents == amount_total.
    });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    // The lookup happened against stripe_customer_id == "cus_known".
    expect(calls).toHaveLength(2);
    expect(calls[1].values).toContain("cus_known");

    // createCreditGrant called once with the expected shape (§6.5 + §7.4 +
    // §12 idempotency table).
    expect(createCreditGrantMock).toHaveBeenCalledTimes(1);
    const [grantSql, grantArgs] = createCreditGrantMock.mock.calls[0];
    // First arg is the db handle the handler passed through; we don't lock
    // identity here, we just confirm it's the same scripted tag.
    expect(grantSql).toBe(db);
    expect(grantArgs).toMatchObject({
      specialistId: "spec-id-1",
      amountCents: 1000,
      idempotencyKey: "cs_test_happy",
      category: "paid",
      source: "checkout",
    });
  });

  it("checkout.session.completed with an unknown Stripe customer returns 200 and grants nothing", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_stranger",
      sessionId: "cs_test_stranger",
      customer: "cus_unknown",
      paymentStatus: "paid",
      amountTotal: 1000,
    }));

    const { sql: db, calls } = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [] }, // SELECT id FROM specialists -> none
    ]);

    const app = buildApp({ stripe, db });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(createCreditGrantMock).not.toHaveBeenCalled();
    // Lookup was attempted, but no DELETE on processed_events was issued —
    // a stale customer is a fully-processed event per §6.5 ("stale customers
    // shouldn't poison the webhook queue").
    expect(calls).toHaveLength(2);
  });

  it("grant insertion failure deletes the processed_events row and responds 500", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_fail",
      sessionId: "cs_test_fail",
      customer: "cus_known",
      paymentStatus: "paid",
      amountTotal: 1000,
    }));

    // The handler throws on a non-duplicate granted=false result. Use that
    // path to trigger the rollback DELETE.
    createCreditGrantMock.mockResolvedValueOnce({
      granted: false,
      reason: "sign_mismatch",
    });

    const { sql: db, calls } = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [{ id: "spec-id-1" }] }, // SELECT id FROM specialists
      { kind: "rows", rows: [] }, // DELETE processed_events WHERE event_id = $1
    ]);

    const app = buildApp({ stripe, db, serviceFeeRate: 0 });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Credit grant failed" });
    expect(createCreditGrantMock).toHaveBeenCalledTimes(1);
    // The third sql call MUST be the rollback DELETE keyed by event id.
    expect(calls).toHaveLength(3);
    const deleteCall = calls[2];
    expect(deleteCall.strings.join("?").toLowerCase()).toContain("delete from processed_events");
    expect(deleteCall.values).toContain("evt_fail");
  });

  it("duplicate grant (idempotency hit) is treated as success — no rollback, 200", async () => {
    const { stripe, constructEvent } = fakeStripeWithVerifier();
    constructEvent.mockReturnValue(fakeCheckoutEvent({
      id: "evt_dupgrant",
      sessionId: "cs_test_dupgrant",
      customer: "cus_known",
      paymentStatus: "paid",
      amountTotal: 1000,
    }));

    // §6.5: "A duplicate-key result (idempotency hit) means another delivery
    // already applied this grant — treat as success."
    createCreditGrantMock.mockResolvedValueOnce({
      granted: false,
      reason: "duplicate",
      grantId: "grant-existing",
    });

    const { sql: db, calls } = scriptedSql([
      { kind: "rows", rows: [] }, // INSERT processed_events
      { kind: "rows", rows: [{ id: "spec-id-1" }] }, // SELECT id FROM specialists
    ]);

    const app = buildApp({ stripe, db, serviceFeeRate: 0 });
    const res = await fetchApp(app, "/api/webhooks/stripe", {
      method: "POST",
      headers: { "Stripe-Signature": "sig" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    // No DELETE — the processed_events row stays.
    expect(calls).toHaveLength(2);
  });
});
