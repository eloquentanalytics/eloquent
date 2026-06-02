import { Hono } from "hono";
import { config } from "../config.js";
import { db, epResults, users } from "../db.js";
import { eq, isNull, and, gt, sql } from "drizzle-orm";
import { sendMeterEvent, ensureStripeCustomer, createCreditGrant } from "../lib/stripe.js";
import { cleanExpiredNonces } from "../lib/siwe.js";
import { createApiKey } from "../lib/api-keys.js";
import { sealSession, setSessionCookie } from "../lib/auth.js";

const internal = new Hono();

internal.post("/api/internal/reconcile-meter-events", async (c) => {
  // Verify cron secret
  const auth = c.req.header("Authorization");
  if (!config.CRON_SECRET || auth !== `Bearer ${config.CRON_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

  // Find results with no meter event that have a cost
  const orphanResults = await db
    .select({
      id: epResults.id,
      resultId: epResults.resultId,
      userId: epResults.userId,
      totalCostUsd: epResults.totalCostUsd,
    })
    .from(epResults)
    .where(
      and(
        isNull(epResults.meterEventIdentifier),
        gt(epResults.createdAt, twentyFourHoursAgo),
        gt(epResults.totalCostUsd, sql`0`)
      )
    )
    .orderBy(epResults.createdAt)
    .limit(50);

  let reconciled = 0;
  let failed = 0;

  for (const result of orphanResults) {
    // Look up user's stripe customer ID
    const [user] = await db
      .select({ stripeCustomerId: users.stripeCustomerId })
      .from(users)
      .where(eq(users.id, result.userId))
      .limit(1);

    if (!user?.stripeCustomerId) {
      console.error(`No Stripe customer for user ${result.userId}, skipping result ${result.resultId}`);
      failed++;
      continue;
    }

    const costMills = Math.ceil(parseFloat(result.totalCostUsd) * 10000);
    const identifier = `ep-${result.resultId}`;

    try {
      await sendMeterEvent(user.stripeCustomerId, costMills, identifier);
      await db
        .update(epResults)
        .set({ meterEventIdentifier: identifier })
        .where(eq(epResults.id, result.id));
      reconciled++;
    } catch (err) {
      console.error(`Failed to reconcile meter event for ${result.resultId}:`, err);
      failed++;
    }
  }

  // Clean up expired SIWE nonces
  const noncesCleared = await cleanExpiredNonces();

  return c.json({ reconciled, failed, total: orphanResults.length, nonces_cleared: noncesCleared });
});

internal.post("/api/internal/provision", async (c) => {
  // Verify admin secret
  const auth = c.req.header("Authorization");
  if (!config.ADMIN_SECRET || auth !== `Bearer ${config.ADMIN_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  // Validate body
  const body = await c.req.json<{ label?: string; email?: string; credit_cents?: number }>();
  const { label, email, credit_cents = 0 } = body;

  if (!label || typeof label !== "string") {
    return c.json({ error: "label is required" }, 400);
  }
  if (!email || typeof email !== "string") {
    return c.json({ error: "email is required" }, 400);
  }
  if (typeof credit_cents !== "number" || credit_cents < 0) {
    return c.json({ error: "credit_cents must be a non-negative number" }, 400);
  }

  const syntheticAuth0Id = `provisioned|${label}`;
  let isNewUser = false;

  // Check for existing user
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.auth0UserId, syntheticAuth0Id))
    .limit(1);

  let userId: string;

  if (existing) {
    userId = existing.id;
  } else {
    // Create new provisioned user
    const [created] = await db
      .insert(users)
      .values({
        auth0UserId: syntheticAuth0Id,
        email,
      })
      .returning({ id: users.id });
    userId = created.id;
    isNewUser = true;
  }

  // Generate API key
  const keyResult = await createApiKey(userId, label);

  // Grant credit if requested
  let creditGrantedCents = 0;
  if (credit_cents > 0) {
    const stripeCustomerId = await ensureStripeCustomer(userId, email);
    const idempotencyKey = `provision-${userId}-${Date.now()}`;
    await createCreditGrant(stripeCustomerId, credit_cents, idempotencyKey, "paid");
    creditGrantedCents = credit_cents;
  }

  return c.json({
    user_id: userId,
    label,
    is_new_user: isNewUser,
    api_key: keyResult.plaintextKey,
    credit_granted_cents: creditGrantedCents,
  }, 201);
});

internal.post("/api/internal/topup", async (c) => {
  const auth = c.req.header("Authorization");
  if (!config.ADMIN_SECRET || auth !== `Bearer ${config.ADMIN_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const body = await c.req.json<{ user_id?: string; label?: string; credit_cents?: number }>();
  const { user_id, label, credit_cents } = body;

  if (!user_id && !label) {
    return c.json({ error: "user_id or label is required" }, 400);
  }
  if (typeof credit_cents !== "number" || credit_cents <= 0) {
    return c.json({ error: "credit_cents must be a positive number" }, 400);
  }

  let user: { id: string; email: string } | undefined;

  if (user_id) {
    [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, user_id))
      .limit(1);
  } else if (label) {
    const syntheticAuth0Id = `provisioned|${label}`;
    [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.auth0UserId, syntheticAuth0Id))
      .limit(1);
  }

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  const stripeCustomerId = await ensureStripeCustomer(user.id, user.email);
  const idempotencyKey = `topup-${user.id}-${Date.now()}`;
  await createCreditGrant(stripeCustomerId, credit_cents, idempotencyKey, "paid");

  return c.json({
    user_id: user.id,
    label: label ?? undefined,
    credit_granted_cents: credit_cents,
  });
});

// POST version for programmatic use (returns JSON)
internal.post("/api/internal/impersonate", async (c) => {
  const auth = c.req.header("Authorization");
  if (!config.ADMIN_SECRET || auth !== `Bearer ${config.ADMIN_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const body = await c.req.json<{ user_id?: string }>();
  if (!body.user_id || typeof body.user_id !== "string") {
    return c.json({ error: "user_id is required" }, 400);
  }

  const [user] = await db
    .select({ id: users.id, auth0UserId: users.auth0UserId, email: users.email })
    .from(users)
    .where(eq(users.id, body.user_id))
    .limit(1);

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  const sealed = await sealSession({
    userId: user.id,
    auth0UserId: user.auth0UserId,
    email: user.email,
  });

  setSessionCookie(c, sealed);
  return c.json({ ok: true, user_id: user.id, email: user.email });
});

// GET version for browser use — sets cookie and redirects to dashboard
internal.get("/api/internal/impersonate", async (c) => {
  const secret = c.req.query("secret");
  const userId = c.req.query("user_id");

  if (!config.ADMIN_SECRET || secret !== config.ADMIN_SECRET) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  if (!userId) {
    return c.json({ error: "user_id query param is required" }, 400);
  }

  const [user] = await db
    .select({ id: users.id, auth0UserId: users.auth0UserId, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  const sealed = await sealSession({
    userId: user.id,
    auth0UserId: user.auth0UserId,
    email: user.email,
  });

  setSessionCookie(c, sealed);
  return c.redirect("/dashboard");
});

export { internal };
