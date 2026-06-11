import { Hono } from "hono";
import { config } from "../config.js";
import { db, epResults, users } from "../db.js";
import { eq, isNull, and, gt, sql } from "drizzle-orm";
import { cleanExpiredNonces } from "../lib/siwe.js";
import { setSessionCookie } from "eloquentsurfaces/auth";
import { accountClient, pollsAuth } from "../lib/auth-instances.js";
import { SESSION_COOKIE_NAME } from "../lib/auth-module.js";
import { log } from "../lib/logger.js";
import { getSpecialistById } from "../lib/account-billing-reads.js";

const internal = new Hono();
const internalLog = log.child({ route: "internal" });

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
    // Look up specialist's stripe customer ID from account schema
    const specialist = await getSpecialistById(result.userId);

    if (!specialist?.stripeCustomerId) {
      internalLog.error(
        { specialist_id: result.userId, poll_id: result.resultId },
        "meter_event_reconcile_missing_stripe_customer",
      );
      failed++;
      continue;
    }

    const costMills = Math.ceil(parseFloat(result.totalCostUsd) * 10000);
    const identifier = `ep-${result.resultId}`;

    try {
      // §6.2 / §9 change 6 — meter sends specialist_id, not stripe_customer_id.
      await accountClient.meterBilling({ specialistId: result.userId, costMills, identifier }, { requestId: c.get("requestId") });
      await db
        .update(epResults)
        .set({ meterEventIdentifier: identifier })
        .where(eq(epResults.id, result.id));
      reconciled++;
    } catch (err) {
      internalLog.error(
        { err, poll_id: result.resultId, specialist_id: result.userId },
        "meter_event_reconcile_failed",
      );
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

  // Delegate to account service (gated — provisionSpecialist, auth.md §6).
  const result = await accountClient.provisionSpecialist(
    { label, email, creditCents: credit_cents },
    { requestId: c.get("requestId") },
  ) as {
    specialist: { id: string };
    api_key: string;
    is_new: boolean;
    credit_granted_cents: number;
  };

  return c.json({
    user_id: result.specialist.id,
    label,
    is_new_user: result.is_new,
    api_key: result.api_key,
    credit_granted_cents: result.credit_granted_cents,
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

  // Look up specialist from account schema
  let specialist: { id: string; email: string; stripeCustomerId: string | null } | null = null;

  if (user_id) {
    specialist = await getSpecialistById(user_id);
  } else if (label) {
    // For label lookup, use account reads via direct SQL
    const rows = await db.execute(sql`
      SELECT id, email, stripe_customer_id
      FROM account.specialists
      WHERE auth0_user_id = ${'provisioned|' + label}
      LIMIT 1
    `);
    if (rows.length > 0) {
      const row = rows[0] as Record<string, unknown>;
      specialist = {
        id: row.id as string,
        email: row.email as string,
        stripeCustomerId: (row.stripe_customer_id as string) ?? null,
      };
    }
  }

  if (!specialist) {
    return c.json({ error: "User not found" }, 404);
  }

  const reqCtx = { requestId: c.get("requestId") };
  await accountClient.ensureCustomer({ specialistId: specialist.id, email: specialist.email }, reqCtx);
  const idempotencyKey = `topup-${specialist.id}-${Date.now()}`;
  // §6.2 / §9 change 6 — credit sends specialist_id, not stripe_customer_id.
  await accountClient.creditBilling(
    { specialistId: specialist.id, amountCents: credit_cents, idempotencyKey, category: "paid" },
    reqCtx,
  );

  return c.json({
    user_id: specialist.id,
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

  const sealed = await pollsAuth.oidc.sealSession({
    specialistId: user.id,
    auth0UserId: user.auth0UserId,
    email: user.email,
  });

  setSessionCookie(c, SESSION_COOKIE_NAME, sealed, { secure: config.NODE_ENV !== "development" });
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

  const sealed = await pollsAuth.oidc.sealSession({
    specialistId: user.id,
    auth0UserId: user.auth0UserId,
    email: user.email,
  });

  setSessionCookie(c, SESSION_COOKIE_NAME, sealed, { secure: config.NODE_ENV !== "development" });
  return c.redirect("/dashboard");
});

export { internal };
