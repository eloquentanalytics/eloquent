import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import {
  upsertSpecialist,
  getSpecialistById,
  createWalletSpecialist,
  provisionSpecialist,
  createAgentSpecialist,
  disableSpecialist,
  enableSpecialist,
  setSpendCaps,
} from "../lib/specialists.js";
import { createCreditGrant } from "../lib/billing.js";
import { listAuditEvents } from "../lib/audit.js";

export interface SpecialistRouteDeps {
  db: postgres.Sql;
  internalGate: MiddlewareHandler;
  requireOwner: MiddlewareHandler;
}

export function createSpecialistRoutes(deps: SpecialistRouteDeps): Hono {
  const { db, internalGate, requireOwner } = deps;
  const app = new Hono();

  // Upsert specialist (authenticated + internal gate). SPEC §6.2, §16.3.
  // Internal gate closes an IDOR: any authenticated caller could previously
  // overwrite another specialist's email by supplying their auth0_user_id.
  // The Auth0 callback invokes upsertSpecialist in-process (not via HTTP),
  // so this gate does not affect the normal OAuth sign-in flow.
  app.post("/api/specialists", internalGate, async (c) => {
    const body = await c.req.json<{ auth0_user_id: string; email: string }>();
    if (!body.auth0_user_id || !body.email) {
      return c.json({ error: "auth0_user_id and email are required" }, 400);
    }
    const { specialist, isNew } = await upsertSpecialist(db, {
      auth0UserId: body.auth0_user_id,
      email: body.email,
    });
    return c.json({ specialist, is_new: isNew }, isNew ? 201 : 200);
  });

  // Create wallet specialist (authenticated + internal gate). SPEC §6.2, §16.2.
  // Gated so arbitrary authenticated callers cannot create wallet specialists.
  // Wallet provisioning is an internal flow; only trusted services may drive it.
  app.post("/api/specialists/wallet", internalGate, async (c) => {
    const body = await c.req.json<{ address: string }>();
    if (!body.address) return c.json({ error: "address is required" }, 400);
    const { specialist, apiKey } = await createWalletSpecialist(db, body.address);
    return c.json({
      specialist,
      api_key: apiKey,
      api_key_warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // Provision specialist (authenticated + internal gate).
  app.post("/api/specialists/provision", internalGate, async (c) => {
    const body = await c.req.json<{
      label: string;
      email: string;
      credit_cents?: number;
    }>();
    if (!body.label || typeof body.label !== "string") {
      return c.json({ error: "label is required" }, 400);
    }
    if (!body.email || typeof body.email !== "string") {
      return c.json({ error: "email is required" }, 400);
    }

    const { specialist, apiKey, isNew } = await provisionSpecialist(db, {
      label: body.label,
      email: body.email,
    });

    let creditGrantedCents = 0;
    if (body.credit_cents && body.credit_cents > 0) {
      const idempotencyKey = `provision-${specialist.id}-${Date.now()}`;
      const result = await createCreditGrant(db, {
        specialistId: specialist.id,
        amountCents: body.credit_cents,
        idempotencyKey,
        category: "paid",
        source: "provision",
        actorSpecialistId: c.get("specialistId") ?? null,
      });
      if (result.granted) creditGrantedCents = body.credit_cents;
    }

    return c.json({
      specialist,
      api_key: apiKey,
      api_key_warning: "Store this key securely. It will not be shown again.",
      is_new: isNew,
      credit_granted_cents: creditGrantedCents,
    }, 201);
  });

  // Register an agent specialist (authenticated + internal gate).
  app.post("/api/specialists/agent", internalGate, async (c) => {
    const body = await c.req.json<{
      owner_id: string;
      label?: string;
      expires_in_seconds?: number;
    }>();
    if (!body.owner_id) return c.json({ error: "owner_id is required" }, 400);
    if (body.expires_in_seconds != null && body.expires_in_seconds < 10) {
      return c.json({ error: "expires_in_seconds must be >= 10" }, 400);
    }

    try {
      const { specialist, apiKey } = await createAgentSpecialist(db, {
        ownerId: body.owner_id,
        label: body.label,
        expiresInSeconds: body.expires_in_seconds,
        actorSpecialistId: c.get("specialistId") ?? null,
      });
      return c.json({
        specialist,
        api_key: apiKey,
        api_key_warning: "Store this key securely. It will not be shown again.",
      }, 201);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "OWNER_NOT_FOUND") return c.json({ error: "owner specialist not found" }, 404);
      if (msg === "AGENTS_CANNOT_OWN_AGENTS") return c.json({ error: "agents cannot own agents" }, 422);
      if (msg === "OWNER_DISABLED") return c.json({ error: "owner specialist is disabled" }, 409);
      throw err;
    }
  });

  // Get specialist by ID (owner only).
  app.get("/api/specialists/:id", requireOwner, async (c) => {
    const id = c.req.param("id");
    const specialist = await getSpecialistById(db, id);
    if (!specialist) return c.json({ error: "Specialist not found" }, 404);
    return c.json({ specialist });
  });

  // Audit log read (owner only). SPEC §6.2.
  app.get("/api/specialists/:id/audit", requireOwner, async (c) => {
    const id = c.req.param("id");
    const limit = parseInt(c.req.query("limit") ?? "50", 10);
    const before = c.req.query("before");
    const eventTypes = c.req.queries("event_type");
    const result = await listAuditEvents(db, {
      specialistId: id,
      limit,
      before: before ?? undefined,
      eventTypes,
    });
    return c.json({
      events: result.events.map((e) => ({
        id: e.id,
        eventType: e.eventType,
        actorSpecialistId: e.actorSpecialistId,
        targetSpecialistId: e.targetSpecialistId,
        metadata: e.metadata,
        createdAt: e.createdAt.toISOString(),
      })),
      next_before: result.nextBefore,
    });
  });

  // Patch per-specialist spend caps (owner only). SPEC §6.4 + §7.8.
  app.patch("/api/specialists/:id/limits", requireOwner, async (c) => {
    const id = c.req.param("id");
    const callerId = c.get("specialistId");

    // §7.8: an agent cannot modify its own caps. `requireOwner` admits
    // self-targeted calls, so the route does the extra check itself: read the
    // target row and, if the caller IS the target and the target has an
    // owner (i.e. is an agent), reject. Only the owner may set agent caps.
    const target = await getSpecialistById(db, id);
    if (target && target.ownerId !== null && callerId === target.id) {
      return c.json({ error: "agents cannot modify their own caps" }, 403);
    }

    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;

    const fieldMap = [
      ["daily_cap_cents", "dailyCapCents"],
      ["monthly_cap_cents", "monthlyCapCents"],
      ["lifetime_cap_cents", "lifetimeCapCents"],
    ] as const;

    const caps: {
      dailyCapCents?: number | null;
      monthlyCapCents?: number | null;
      lifetimeCapCents?: number | null;
    } = {};

    for (const [snake, camel] of fieldMap) {
      if (!(snake in body)) continue;
      const v = body[snake];
      if (v === null) {
        caps[camel] = null;
        continue;
      }
      // Booleans must be rejected explicitly — `typeof true !== "number"` but
      // be defensive; `Number.isInteger` already rejects non-numbers and
      // floats. Negative ints also fail.
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
        return c.json({
          error: `${snake} must be a non-negative integer or null`,
        }, 400);
      }
      caps[camel] = v;
    }

    const result = await setSpendCaps(db, id, caps);
    return c.json({
      daily_cap_cents: result.dailyCapCents,
      monthly_cap_cents: result.monthlyCapCents,
      lifetime_cap_cents: result.lifetimeCapCents,
    });
  });

  // Disable / enable — gating depends on whether the target is an owner or agent.
  // (SPEC §6.2.) The asymmetric gating logic is encoded as a per-request branch:
  // for an owner target we require the internal gate; for an agent target we
  // require the caller to own the agent.
  app.post("/api/specialists/:id/disable", async (c) => {
    return handleDisableEnable(c, db, internalGate, "disable");
  });
  app.post("/api/specialists/:id/enable", async (c) => {
    return handleDisableEnable(c, db, internalGate, "enable");
  });

  return app;
}

async function handleDisableEnable(
  c: import("hono").Context,
  db: postgres.Sql,
  internalGate: MiddlewareHandler,
  op: "disable" | "enable",
): Promise<Response> {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "Specialist not found" }, 404);
  const [target] = await db`
    SELECT id, owner_id FROM specialists WHERE id = ${id} LIMIT 1
  `;
  if (!target) return c.json({ error: "Specialist not found" }, 404);

  const callerId = c.get("specialistId");
  const targetOwnerId = (target.owner_id as string | null) ?? null;

  if (targetOwnerId == null) {
    // Owner target → internal gate required.
    let gateOk = false;
    const fakeNext = async () => { gateOk = true; };
    const gateResult = await internalGate(c, fakeNext);
    if (!gateOk) return gateResult as Response;
  } else {
    // Agent target → caller must own the agent.
    if (callerId !== targetOwnerId) return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json().catch(() => ({} as { reason?: string }));
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  const result = op === "disable"
    ? await disableSpecialist(db, id, reason, callerId, sourceIp(c))
    : await enableSpecialist(db, id, reason, callerId, sourceIp(c));
  if (!result) return c.json({ error: "Specialist not found" }, 404);
  return c.json({ specialist: result.specialist, already: result.already });
}

function sourceIp(c: import("hono").Context): string | null {
  const env = (c as { env?: { incoming?: { socket?: { remoteAddress?: string } } } }).env;
  return env?.incoming?.socket?.remoteAddress ?? null;
}
