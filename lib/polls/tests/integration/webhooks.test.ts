import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

// Mock stripe module to control signature verification and credit grants
vi.mock("../../src/lib/stripe.js", () => ({
  stripe: {
    webhooks: { constructEvent: vi.fn() },
  },
  createCreditGrant: vi.fn(),
  ensureStripeCustomer: vi.fn(),
  getEffectiveBalance: vi.fn(),
  sendMeterEvent: vi.fn(),
}));

import { stripe, createCreditGrant } from "../../src/lib/stripe.js";
import { app } from "../../src/app.js";
import { db, processedEvents } from "../../src/db.js";
import { sql, eq } from "drizzle-orm";

const mockConstructEvent = vi.mocked(stripe.webhooks.constructEvent);
const mockCreateCreditGrant = vi.mocked(createCreditGrant);

function makeCheckoutEvent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_${id}`,
        payment_status: "paid",
        customer: "cus_test_wh",
        amount_total: 1100, // 1000 * 1.10 = 1100
        metadata: { credit_amount_cents: "1000" },
        ...overrides,
      },
    },
  };
}

function postWebhook(body: string, sig = "valid-sig") {
  return app.request("/api/webhooks/stripe", {
    method: "POST",
    headers: {
      "stripe-signature": sig,
      "Content-Type": "application/json",
    },
    body,
  });
}

describe("Webhook Security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM processed_events WHERE event_id LIKE 'evt_test%'`);
  });

  // --- Signature verification ---

  it("rejects request with missing stripe-signature header", async () => {
    const res = await app.request("/api/webhooks/stripe", {
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Missing stripe-signature header" });
  });

  it("rejects request with invalid signature", async () => {
    mockConstructEvent.mockImplementationOnce(() => {
      throw new Error("Invalid signature");
    });

    const res = await postWebhook("{}", "bad-sig");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Invalid signature" });
  });

  // --- Idempotency ---

  it("processes a valid event and records it in processed_events", async () => {
    const event = makeCheckoutEvent("evt_test_new_1");
    mockConstructEvent.mockReturnValueOnce(event as never);
    mockCreateCreditGrant.mockResolvedValueOnce(undefined);

    const res = await postWebhook(JSON.stringify(event));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    // Verify event was recorded in DB
    const [recorded] = await db
      .select()
      .from(processedEvents)
      .where(eq(processedEvents.eventId, "evt_test_new_1"));
    expect(recorded).toBeTruthy();
    expect(recorded.eventType).toBe("checkout.session.completed");

    // Verify credit grant was called
    expect(mockCreateCreditGrant).toHaveBeenCalledWith("cus_test_wh", 1000, "cs_evt_test_new_1");
  });

  it("deduplicates events — second delivery skips processing", async () => {
    const eventId = "evt_test_dedup_1";
    const event = makeCheckoutEvent(eventId);
    mockConstructEvent.mockReturnValue(event as never);
    mockCreateCreditGrant.mockResolvedValue(undefined);

    // First delivery — should process
    const res1 = await postWebhook(JSON.stringify(event));
    expect(res1.status).toBe(200);
    expect(mockCreateCreditGrant).toHaveBeenCalledTimes(1);

    // Second delivery — same event_id, should be deduped
    const res2 = await postWebhook(JSON.stringify(event));
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ received: true });

    // createCreditGrant must NOT be called again
    expect(mockCreateCreditGrant).toHaveBeenCalledTimes(1);
  });

  // --- Payment validation ---

  it("skips processing for unpaid sessions", async () => {
    const event = makeCheckoutEvent("evt_test_unpaid_1", { payment_status: "unpaid" });
    mockConstructEvent.mockReturnValueOnce(event as never);

    const res = await postWebhook(JSON.stringify(event));
    expect(res.status).toBe(200);
    expect(mockCreateCreditGrant).not.toHaveBeenCalled();
  });

  it("derives credit from amount_total, not metadata (tamper prevention)", async () => {
    // Metadata says 1000 cents, but amount_total is only 100 cents.
    // Credit should be derived from amount_total: Math.round(100 / 1.1) = 91
    const event = makeCheckoutEvent("evt_test_tamper_1", {
      amount_total: 100,
      metadata: { credit_amount_cents: "1000" },
    });
    mockConstructEvent.mockReturnValueOnce(event as never);
    mockCreateCreditGrant.mockResolvedValueOnce(undefined);

    const res = await postWebhook(JSON.stringify(event));
    expect(res.status).toBe(200);
    // Credit is derived from amount_total (91), NOT the tampered metadata (1000)
    expect(mockCreateCreditGrant).toHaveBeenCalledWith("cus_test_wh", 91, "cs_evt_test_tamper_1");
  });

  // --- Edge cases ---

  it("returns 500 when credit grant fails and removes processed row for retry", async () => {
    const eventId = "evt_test_grant_fail_1";
    const event = makeCheckoutEvent(eventId);
    mockConstructEvent.mockReturnValueOnce(event as never);
    mockCreateCreditGrant.mockRejectedValueOnce(new Error("stripe unavailable"));

    const res = await postWebhook(JSON.stringify(event));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "Credit grant failed" });

    const [recorded] = await db
      .select()
      .from(processedEvents)
      .where(eq(processedEvents.eventId, eventId));
    expect(recorded).toBeUndefined();
  });

  it("retry succeeds after credit grant failure", async () => {
    const eventId = "evt_test_grant_retry_1";
    const event = makeCheckoutEvent(eventId);
    mockConstructEvent.mockReturnValue(event as never);
    mockCreateCreditGrant.mockRejectedValueOnce(new Error("fail once")).mockResolvedValue(undefined);

    const res1 = await postWebhook(JSON.stringify(event));
    expect(res1.status).toBe(500);

    const res2 = await postWebhook(JSON.stringify(event));
    expect(res2.status).toBe(200);
    expect(mockCreateCreditGrant).toHaveBeenCalledTimes(2);
  });

  it("acknowledges unhandled event types without error", async () => {
    const event = { id: "evt_test_other_1", type: "customer.updated", data: { object: {} } };
    mockConstructEvent.mockReturnValueOnce(event as never);

    const res = await postWebhook(JSON.stringify(event));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(mockCreateCreditGrant).not.toHaveBeenCalled();
  });
});
