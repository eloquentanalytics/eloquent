import { Hono } from "hono";
import { eq, and } from "drizzle-orm";
import { requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";
import { db, pollSubscriptions } from "../db.js";

const subscriptions = new Hono();

// GET /api/subscriptions/:resultId — check if current user is subscribed
subscriptions.get("/api/subscriptions/:resultId", requireAuth, async (c) => {
  const userId = getAuth(c)?.specialistId ?? "";
  const resultId = c.req.param("resultId");

  const rows = await db
    .select({ id: pollSubscriptions.id })
    .from(pollSubscriptions)
    .where(and(eq(pollSubscriptions.userId, userId), eq(pollSubscriptions.resultId, resultId)))
    .limit(1);

  return c.json({ subscribed: rows.length > 0 });
});

// POST /api/subscriptions/:resultId — subscribe (idempotent)
subscriptions.post("/api/subscriptions/:resultId", requireAuth, async (c) => {
  const userId = getAuth(c)?.specialistId ?? "";
  const resultId = c.req.param("resultId");

  await db
    .insert(pollSubscriptions)
    .values({ userId, resultId })
    .onConflictDoNothing({ target: [pollSubscriptions.userId, pollSubscriptions.resultId] });

  return c.json({ subscribed: true }, 201);
});

// DELETE /api/subscriptions/:resultId — unsubscribe (idempotent)
subscriptions.delete("/api/subscriptions/:resultId", requireAuth, async (c) => {
  const userId = getAuth(c)?.specialistId ?? "";
  const resultId = c.req.param("resultId");

  await db
    .delete(pollSubscriptions)
    .where(and(eq(pollSubscriptions.userId, userId), eq(pollSubscriptions.resultId, resultId)));

  return c.json({ subscribed: false });
});

export { subscriptions };
