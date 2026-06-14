import type postgres from "postgres";
import type Stripe from "stripe";
import { createLogger } from "eloquentsurfaces";
import { emitAuditEvent, runInTx, type SqlOrTx } from "./audit.js";

/**
 * Module-scoped logger. Billing helpers are called from many call sites
 * (backend handlers, internal HTTP routes) and threading a logger argument
 * through every public function for a single `usage_rejected` warning would
 * mean touching every caller. A module-scoped instance with
 * `service: "account"` keeps the operator-visible field set identical to the
 * app-wide logger threaded through `createAccountApp` — both emit JSON lines
 * to stdout that journald collates by container.
 */
const log = createLogger({ service: "account" });

// ---------------------------------------------------------------------------
// §7.1 Ensure Stripe customer (the only Stripe billing call site left)
// ---------------------------------------------------------------------------

/**
 * Ensure a Stripe Customer exists for the specialist. Idempotent. SPEC §7.1.
 * NOTE: This function NO LONGER creates a metered subscription — Stripe is
 * used only for the card-charging Checkout flow.
 */
export async function ensureStripeCustomer(
  sql: SqlOrTx,
  stripe: Stripe,
  specialistId: string,
  email: string,
): Promise<string> {
  const [specialist] = await sql`
    SELECT stripe_customer_id FROM specialists WHERE id = ${specialistId} LIMIT 1
  `;
  if (!specialist) throw new Error(`Specialist not found: ${specialistId}`);
  if (specialist.stripe_customer_id) return specialist.stripe_customer_id as string;

  const customer = await stripe.customers.create(
    { email, metadata: { specialist_id: specialistId } },
    { idempotencyKey: `eq-customer-${specialistId}` },
  );

  await sql`
    UPDATE specialists
    SET stripe_customer_id = ${customer.id}, updated_at = now()
    WHERE id = ${specialistId}
  `;

  return customer.id;
}

// ---------------------------------------------------------------------------
// Helpers shared by the local-ledger ops below
// ---------------------------------------------------------------------------

interface ResolvedRoot {
  id: string;
  ownerId: string | null;
}

async function readSpecialist(
  sql: SqlOrTx,
  specialistId: string,
): Promise<{ id: string; ownerId: string | null } | null> {
  const [row] = await sql`
    SELECT id, owner_id FROM specialists WHERE id = ${specialistId} LIMIT 1
  `;
  if (!row) return null;
  return { id: row.id as string, ownerId: (row.owner_id as string | null) ?? null };
}

async function resolveBillingRootRow(
  sql: SqlOrTx,
  specialistId: string,
): Promise<ResolvedRoot | null> {
  const row = await readSpecialist(sql, specialistId);
  if (!row) return null;
  const rootId = row.ownerId ?? row.id;
  return { id: rootId, ownerId: null };
}

async function listAgentsOfRoot(sql: SqlOrTx, rootId: string): Promise<string[]> {
  const rows = await sql`
    SELECT id FROM specialists WHERE owner_id = ${rootId}
  `;
  return rows.map((r) => r.id as string);
}

function ceilMillsToCents(mills: bigint): number {
  // ceil(mills / 10). bigint to keep precision on big sums.
  return Number((mills + 9n) / 10n);
}

// ---------------------------------------------------------------------------
// §7.2 Effective balance (local ledger; no Stripe)
// ---------------------------------------------------------------------------

export interface EffectiveBalance {
  balanceCents: number;
  usageCents: number;
  heldCents: number;
}

/**
 * SPEC §7.2. Resolves billing root, sums grants minus consumed minus held,
 * clamps at zero. `usageCents` reflects rolling 30 days of usage.
 */
export async function getEffectiveBalance(
  sql: SqlOrTx,
  specialistId: string,
): Promise<EffectiveBalance> {
  const root = await resolveBillingRootRow(sql, specialistId);
  if (!root) return { balanceCents: 0, usageCents: 0, heldCents: 0 };

  // Granted (root only).
  const [grantedRow] = await sql`
    SELECT COALESCE(SUM(amount_cents), 0)::bigint AS sum
    FROM credit_grants
    WHERE specialist_id = ${root.id}
      AND (expires_at IS NULL OR expires_at > now())
  `;
  const grantedCents = Number((grantedRow?.sum as bigint | number | null) ?? 0);

  const agentIds = await listAgentsOfRoot(sql, root.id);
  const allActors = [root.id, ...agentIds];

  // Consumed (root + agents).
  const [consumedRow] = await sql`
    SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
    FROM usage_events
    WHERE specialist_id = ANY(${allActors})
  `;
  const consumedMills = BigInt((consumedRow?.sum as bigint | number | null) ?? 0);
  const consumedCents = ceilMillsToCents(consumedMills);

  // Held (active holds across root + agents) — table may not exist before
  // Chunk B; the catch handles that gracefully.
  let heldMills = 0n;
  try {
    const [heldRow] = await sql`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_holds
      WHERE specialist_id = ANY(${allActors})
        AND settled_event_id IS NULL
        AND released_at IS NULL
        AND expires_at > now()
    `;
    heldMills = BigInt((heldRow?.sum as bigint | number | null) ?? 0);
  } catch (err: unknown) {
    if (!isUndefinedTableError(err)) throw err;
  }
  const heldCents = ceilMillsToCents(heldMills);

  const balanceCents = Math.max(grantedCents - consumedCents - heldCents, 0);

  // Recent usage: last 30 days, root + agents.
  const [recentRow] = await sql`
    SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
    FROM usage_events
    WHERE specialist_id = ANY(${allActors})
      AND recorded_at >= now() - interval '30 days'
  `;
  const recentMills = BigInt((recentRow?.sum as bigint | number | null) ?? 0);
  const usageCents = ceilMillsToCents(recentMills);

  return { balanceCents, usageCents, heldCents };
}

function isUndefinedTableError(err: unknown): boolean {
  // Postgres SQLSTATE 42P01 — undefined_table.
  return typeof err === "object"
    && err !== null
    && "code" in err
    && (err as { code: string }).code === "42P01";
}

// ---------------------------------------------------------------------------
// §7.3 Record usage event — atomic with respect to billing-root concurrent calls
// ---------------------------------------------------------------------------

export type CapName = "daily" | "monthly" | "lifetime";

export type RecordUsageResult =
  | { recorded: true; eventId: string }
  | { recorded: false; reason: "duplicate" }
  | { recorded: false; reason: "insufficient_balance" }
  | { recorded: false; reason: "cap_exceeded"; cap: CapName };

/**
 * SPEC §7.3. ATOMIC against concurrent calls on the same billing root: we
 * take a row-level lock on the root specialist for the entire check-and-insert
 * sequence. That keeps two parallel calls from both passing the balance
 * check and over-committing.
 */
export async function recordUsageEvent(
  sql: SqlOrTx,
  args: {
    actorSpecialistId: string;
    costMills: number;
    identifier: string;
    metadata?: Record<string, unknown> | null;
  },
): Promise<RecordUsageResult> {
  const { actorSpecialistId, costMills, identifier, metadata } = args;

  return runInTx(sql, async (tx) => {
    // Resolve + lock the billing root for the duration of the tx.
    const [actorRow] = await tx`
      SELECT id, owner_id FROM specialists WHERE id = ${actorSpecialistId} LIMIT 1
    `;
    if (!actorRow) {
      // Match the duplicate path: caller can't usefully distinguish a missing
      // actor from a bad balance call. Surface as a generic error here.
      throw new Error("SPECIALIST_NOT_FOUND");
    }
    const rootId = ((actorRow.owner_id as string | null) ?? actorRow.id) as string;
    await tx`SELECT 1 FROM specialists WHERE id = ${rootId} FOR UPDATE`;

    // Cap check against the actor's own caps.
    const capFailure = await checkActorCaps(tx, actorSpecialistId, BigInt(costMills));
    if (capFailure) {
      logUsageRejected(actorSpecialistId, capFailure.reason, costMills, capFailure.cap);
      return capFailure;
    }

    // Balance check against the root.
    const bal = await getEffectiveBalance(tx, rootId);
    const costCents = ceilMillsToCents(BigInt(costMills));
    if (bal.balanceCents < costCents) {
      logUsageRejected(actorSpecialistId, "insufficient_balance", costMills);
      return { recorded: false, reason: "insufficient_balance" };
    }

    // Insert (idempotency via UNIQUE on identifier).
    try {
      const [inserted] = await tx`
        INSERT INTO usage_events (specialist_id, cost_mills, identifier, metadata)
        VALUES (
          ${actorSpecialistId},
          ${costMills},
          ${identifier},
          ${metadata ? tx.json(metadata as postgres.JSONValue) : null}
        )
        RETURNING id
      `;
      return { recorded: true, eventId: inserted.id as string };
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        logUsageRejected(actorSpecialistId, "duplicate", costMills);
        return { recorded: false, reason: "duplicate" };
      }
      throw err;
    }
  });
}

interface CapFailure {
  recorded: false;
  reason: "cap_exceeded";
  cap: CapName;
}

async function checkActorCaps(
  sql: SqlOrTx,
  actorId: string,
  proposedMills: bigint,
): Promise<CapFailure | null> {
  const [caps] = await sql`
    SELECT daily_cap_cents, monthly_cap_cents, lifetime_cap_cents
    FROM specialists WHERE id = ${actorId} LIMIT 1
  `;
  if (!caps) return null;

  const daily = (caps.daily_cap_cents as number | null) ?? null;
  const monthly = (caps.monthly_cap_cents as number | null) ?? null;
  const lifetime = (caps.lifetime_cap_cents as number | null) ?? null;

  if (daily == null && monthly == null && lifetime == null) return null;

  // Active hold total (this actor only).
  let holdMills = 0n;
  try {
    const [holdRow] = await sql`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_holds
      WHERE specialist_id = ${actorId}
        AND settled_event_id IS NULL
        AND released_at IS NULL
        AND expires_at > now()
    `;
    holdMills = BigInt((holdRow?.sum as bigint | number | null) ?? 0);
  } catch (err) {
    if (!isUndefinedTableError(err)) throw err;
  }

  if (daily != null) {
    const [row] = await sql`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_events
      WHERE specialist_id = ${actorId}
        AND recorded_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        AND recorded_at <  date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 day'
    `;
    const usedMills = BigInt((row?.sum as bigint | number | null) ?? 0);
    const totalCents = ceilMillsToCents(usedMills + holdMills + proposedMills);
    if (totalCents > daily) return { recorded: false, reason: "cap_exceeded", cap: "daily" };
  }
  if (monthly != null) {
    const [row] = await sql`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_events
      WHERE specialist_id = ${actorId}
        AND recorded_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        AND recorded_at <  date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 month'
    `;
    const usedMills = BigInt((row?.sum as bigint | number | null) ?? 0);
    const totalCents = ceilMillsToCents(usedMills + holdMills + proposedMills);
    if (totalCents > monthly) return { recorded: false, reason: "cap_exceeded", cap: "monthly" };
  }
  if (lifetime != null) {
    const [row] = await sql`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_events
      WHERE specialist_id = ${actorId}
    `;
    const usedMills = BigInt((row?.sum as bigint | number | null) ?? 0);
    const totalCents = ceilMillsToCents(usedMills + holdMills + proposedMills);
    if (totalCents > lifetime) return { recorded: false, reason: "cap_exceeded", cap: "lifetime" };
  }
  return null;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object"
    && err !== null
    && "code" in err
    && (err as { code: string }).code === "23505";
}

function logUsageRejected(
  specialistId: string,
  reason: "insufficient_balance" | "cap_exceeded" | "duplicate",
  costMills: number,
  cap?: CapName,
): void {
  log.warn(
    {
      specialist_id: specialistId,
      reason,
      ...(cap ? { cap } : {}),
      cost_mills: costMills,
    },
    "usage_rejected",
  );
}

// ---------------------------------------------------------------------------
// §7.4 Create credit grant — local insert, idempotent, transactional audit
// ---------------------------------------------------------------------------

export type CreditCategory = "paid" | "promotional" | "reversal";

export type CreditGrantResult =
  | { granted: true; grantId: string }
  | { granted: false; reason: "duplicate"; grantId: string }
  | { granted: false; reason: "sign_mismatch" };

export async function createCreditGrant(
  sql: SqlOrTx,
  args: {
    specialistId: string;
    amountCents: number;
    idempotencyKey: string;
    category?: CreditCategory;
    source?: string;
    metadata?: Record<string, unknown> | null;
    expiresAt?: Date | string | null;
    actorSpecialistId?: string | null;
    sourceIp?: string | null;
  },
): Promise<CreditGrantResult> {
  const category: CreditCategory = args.category ?? "paid";
  const source = args.source ?? "manual";
  const amount = args.amountCents;
  const expiresAt = args.expiresAt
    ? (typeof args.expiresAt === "string" ? new Date(args.expiresAt) : args.expiresAt)
    : null;

  // Sign rule (SPEC §7.4).
  if ((category === "paid" || category === "promotional") && amount <= 0) {
    return { granted: false, reason: "sign_mismatch" };
  }
  if (category === "reversal" && amount >= 0) {
    return { granted: false, reason: "sign_mismatch" };
  }

  return runInTx(sql, async (tx) => {
    // Resolve billing root — grants always attribute to the root, not an agent.
    const actor = await readSpecialist(tx, args.specialistId);
    if (!actor) throw new Error("SPECIALIST_NOT_FOUND");
    const rootId = actor.ownerId ?? actor.id;

    try {
      const [inserted] = await tx`
        INSERT INTO credit_grants (
          specialist_id, amount_cents, category, source, idempotency_key, metadata, expires_at
        )
        VALUES (
          ${rootId},
          ${amount},
          ${category},
          ${source},
          ${args.idempotencyKey},
          ${args.metadata ? tx.json(args.metadata as postgres.JSONValue) : null},
          ${expiresAt}
        )
        RETURNING id
      `;
      const grantId = inserted.id as string;

      await emitAuditEvent(tx, {
        eventType: amount < 0 ? "credit.reversed" : "credit.granted",
        actorSpecialistId: args.actorSpecialistId ?? null,
        targetSpecialistId: rootId,
        metadata: amount < 0
          ? {
              grant_id: grantId,
              amount_cents: amount,
              source,
              ...(args.metadata && typeof args.metadata === "object" && "original_grant_id" in args.metadata
                ? { original_grant_id: (args.metadata as Record<string, unknown>).original_grant_id }
                : {}),
            }
          : {
              grant_id: grantId,
              amount_cents: amount,
              category,
              source,
            },
        sourceIp: args.sourceIp ?? null,
      });

      return { granted: true, grantId };
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        const [existing] = await tx`
          SELECT id FROM credit_grants WHERE idempotency_key = ${args.idempotencyKey} LIMIT 1
        `;
        return { granted: false, reason: "duplicate", grantId: existing.id as string };
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// §7.5 Place hold — atomic against concurrent calls on the same billing root
// ---------------------------------------------------------------------------

export type PlaceHoldResult =
  | { placed: true; holdId: string; expiresAt: Date }
  | { placed: false; reason: "duplicate"; holdId: string; expiresAt: Date }
  | { placed: false; reason: "identifier_closed" }
  | { placed: false; reason: "insufficient_balance" }
  | { placed: false; reason: "cap_exceeded"; cap: CapName };

/**
 * SPEC §7.5. ATOMIC against concurrent placements on the same billing root:
 * we lock the root specialist row for the duration of the tx so that the
 * idempotency lookup, cap check, balance check, and insert observe a
 * consistent snapshot.
 *
 * NOTE on audit vocabulary: SPEC §2.2 does not name a hold-specific audit
 * event; this implementation does not emit one for placement (matches the
 * §7.5 step list which mentions no audit emission). If/when the spec adds
 * `usage.hold_placed`, wire it in here.
 */
export async function placeHold(
  sql: SqlOrTx,
  args: {
    actorSpecialistId: string;
    costMills: number;
    identifier: string;
    ttlSeconds?: number;
  },
): Promise<PlaceHoldResult> {
  const { actorSpecialistId, costMills, identifier } = args;
  const ttlSeconds = args.ttlSeconds ?? 300;

  return runInTx(sql, async (tx) => {
    const [actorRow] = await tx`
      SELECT id, owner_id FROM specialists WHERE id = ${actorSpecialistId} LIMIT 1
    `;
    if (!actorRow) throw new Error("SPECIALIST_NOT_FOUND");
    const rootId = ((actorRow.owner_id as string | null) ?? actorRow.id) as string;
    await tx`SELECT 1 FROM specialists WHERE id = ${rootId} FOR UPDATE`;

    // Idempotency lookup: any existing hold with this identifier?
    const [existing] = await tx`
      SELECT id, expires_at, settled_event_id, released_at
      FROM usage_holds
      WHERE identifier = ${identifier}
      LIMIT 1
    `;
    if (existing) {
      const expiresAt = existing.expires_at as Date;
      const settled = existing.settled_event_id != null;
      const released = existing.released_at != null;
      const expired = expiresAt.getTime() <= Date.now();
      const active = !settled && !released && !expired;
      if (active) {
        return {
          placed: false,
          reason: "duplicate",
          holdId: existing.id as string,
          expiresAt,
        };
      }
      logUsageRejected(actorSpecialistId, "duplicate", costMills);
      return { placed: false, reason: "identifier_closed" };
    }

    // Cap check against the actor's own caps. Same algorithm as §7.3.
    const capFailure = await checkActorCaps(tx, actorSpecialistId, BigInt(costMills));
    if (capFailure) {
      logUsageRejected(actorSpecialistId, capFailure.reason, costMills, capFailure.cap);
      return { placed: false, reason: "cap_exceeded", cap: capFailure.cap };
    }

    // Balance check against the root.
    const bal = await getEffectiveBalance(tx, rootId);
    const costCents = ceilMillsToCents(BigInt(costMills));
    if (bal.balanceCents < costCents) {
      logUsageRejected(actorSpecialistId, "insufficient_balance", costMills);
      return { placed: false, reason: "insufficient_balance" };
    }

    // Insert. UNIQUE on identifier — concurrent placers that lost the
    // race surface 23505. Resolve by re-reading the winning row and
    // returning the "duplicate" or "identifier_closed" branch accordingly.
    try {
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
      const [inserted] = await tx`
        INSERT INTO usage_holds (specialist_id, cost_mills, identifier, expires_at)
        VALUES (${actorSpecialistId}, ${costMills}, ${identifier}, ${expiresAt})
        RETURNING id, expires_at
      `;
      const holdId = inserted.id as string;
      const expires = inserted.expires_at as Date;
      // SPEC §2.2 — audit row for the new hold. Same-tx with the INSERT.
      await emitAuditEvent(tx, {
        eventType: "usage.hold_placed",
        actorSpecialistId,
        targetSpecialistId: rootId,
        metadata: {
          hold_id: holdId,
          identifier,
          cost_mills: costMills,
          expires_at: expires.toISOString(),
        },
      });
      return { placed: true, holdId, expiresAt: expires };
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        const [row] = await tx`
          SELECT id, expires_at, settled_event_id, released_at
          FROM usage_holds WHERE identifier = ${identifier} LIMIT 1
        `;
        if (row) {
          const expiresAt = row.expires_at as Date;
          const active = row.settled_event_id == null
            && row.released_at == null
            && expiresAt.getTime() > Date.now();
          if (active) {
            return {
              placed: false,
              reason: "duplicate",
              holdId: row.id as string,
              expiresAt,
            };
          }
        }
        return { placed: false, reason: "identifier_closed" };
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// §7.6 Settle hold — atomically convert an active hold into a usage_events row
// ---------------------------------------------------------------------------

export type SettleHoldResult =
  | { settled: true; eventId: string; refundedMills: number }
  | { settled: false; reason: "not_found" }
  | { settled: false; reason: "settled" }
  | { settled: false; reason: "released" }
  | { settled: false; reason: "expired" }
  | { settled: false; reason: "over_spend" }
  | { settled: false; reason: "duplicate_event_identifier" };

/**
 * SPEC §7.6. Looks up the hold, locks its billing root, verifies state,
 * inserts the resulting usage_events row, points the hold at it.
 *
 * SPEC §2.2 — emits a `usage.hold_settled` audit event in the same
 * transaction with metadata shape:
 *   { hold_id, event_id, identifier, event_identifier, final_cost_mills, refunded_mills }
 */
export async function settleHold(
  sql: SqlOrTx,
  args: {
    holdId: string;
    eventIdentifier: string;
    finalCostMills?: number;
    metadata?: Record<string, unknown> | null;
  },
): Promise<SettleHoldResult> {
  const { holdId, eventIdentifier, metadata } = args;

  return runInTx(sql, async (tx) => {
    const [hold] = await tx`
      SELECT id, specialist_id, cost_mills, expires_at,
             settled_event_id, released_at, identifier
      FROM usage_holds WHERE id = ${holdId} LIMIT 1
    `;
    if (!hold) return { settled: false, reason: "not_found" };

    // Lock the billing root before mutating.
    const [actorRow] = await tx`
      SELECT id, owner_id FROM specialists WHERE id = ${hold.specialist_id} LIMIT 1
    `;
    if (!actorRow) throw new Error("SPECIALIST_NOT_FOUND");
    const rootId = ((actorRow.owner_id as string | null) ?? actorRow.id) as string;
    await tx`SELECT 1 FROM specialists WHERE id = ${rootId} FOR UPDATE`;

    // State checks (§7.6 step 2). Re-read after the lock to avoid races.
    const [locked] = await tx`
      SELECT id, specialist_id, cost_mills, expires_at,
             settled_event_id, released_at
      FROM usage_holds WHERE id = ${holdId} LIMIT 1
    `;
    if (!locked) return { settled: false, reason: "not_found" };

    if (locked.settled_event_id != null) {
      return { settled: false, reason: "settled" };
    }
    if (locked.released_at != null) {
      return { settled: false, reason: "released" };
    }
    const expiresAt = locked.expires_at as Date;
    if (expiresAt.getTime() <= Date.now()) {
      return { settled: false, reason: "expired" };
    }

    const holdMills = Number(locked.cost_mills as number | bigint);
    const finalCostMills = args.finalCostMills ?? holdMills;

    // §7.6 step 3 — over-spend rejection.
    if (finalCostMills > holdMills) {
      return { settled: false, reason: "over_spend" };
    }

    // Insert usage_events row.
    let eventId: string;
    try {
      const [inserted] = await tx`
        INSERT INTO usage_events (specialist_id, cost_mills, identifier, metadata)
        VALUES (
          ${locked.specialist_id as string},
          ${finalCostMills},
          ${eventIdentifier},
          ${metadata ? tx.json(metadata as postgres.JSONValue) : null}
        )
        RETURNING id
      `;
      eventId = inserted.id as string;
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        return { settled: false, reason: "duplicate_event_identifier" };
      }
      throw err;
    }

    await tx`
      UPDATE usage_holds
      SET settled_event_id = ${eventId}
      WHERE id = ${holdId}
    `;

    const refundedMills = holdMills - finalCostMills;
    // SPEC §2.2 — audit row for the settlement. Same-tx with the UPDATE.
    await emitAuditEvent(tx, {
      eventType: "usage.hold_settled",
      actorSpecialistId: null,
      targetSpecialistId: rootId,
      metadata: {
        hold_id: holdId,
        event_id: eventId,
        identifier: hold.identifier as string,
        event_identifier: eventIdentifier,
        final_cost_mills: finalCostMills,
        refunded_mills: refundedMills,
      },
    });

    return { settled: true, eventId, refundedMills };
  });
}

// ---------------------------------------------------------------------------
// §7.7 Release hold — close without spending
// ---------------------------------------------------------------------------

export type ReleaseHoldResult =
  | { released: true; alreadyClosed: boolean }
  | { released: false; reason: "not_found" }
  | { released: false; reason: "settled" };

/**
 * SPEC §7.7. Settlement is terminal (reject); already-released or already-
 * expired are idempotent successes (alreadyClosed=true); otherwise stamp
 * released_at = now() (alreadyClosed=false).
 *
 * NOTE on audit vocabulary: SPEC §2.2 does not name a hold-specific audit
 * event; if/when the spec adds `usage.hold_released` wire it in here.
 */
export async function releaseHold(
  sql: SqlOrTx,
  args: { holdId: string },
): Promise<ReleaseHoldResult> {
  const { holdId } = args;

  return runInTx(sql, async (tx) => {
    const [hold] = await tx`
      SELECT id, specialist_id, expires_at, settled_event_id, released_at
      FROM usage_holds WHERE id = ${holdId} LIMIT 1
    `;
    if (!hold) return { released: false, reason: "not_found" };

    // Lock the billing root before mutating.
    const [actorRow] = await tx`
      SELECT id, owner_id FROM specialists WHERE id = ${hold.specialist_id} LIMIT 1
    `;
    if (!actorRow) throw new Error("SPECIALIST_NOT_FOUND");
    const rootId = ((actorRow.owner_id as string | null) ?? actorRow.id) as string;
    await tx`SELECT 1 FROM specialists WHERE id = ${rootId} FOR UPDATE`;

    const [locked] = await tx`
      SELECT id, expires_at, settled_event_id, released_at
      FROM usage_holds WHERE id = ${holdId} LIMIT 1
    `;
    if (!locked) return { released: false, reason: "not_found" };

    if (locked.settled_event_id != null) {
      return { released: false, reason: "settled" };
    }
    if (locked.released_at != null) {
      return { released: true, alreadyClosed: true };
    }
    const expiresAt = locked.expires_at as Date;
    if (expiresAt.getTime() <= Date.now()) {
      return { released: true, alreadyClosed: true };
    }

    await tx`
      UPDATE usage_holds
      SET released_at = now()
      WHERE id = ${holdId}
    `;
    // SPEC §2.2 — audit row for the explicit release. Same-tx with the UPDATE.
    await emitAuditEvent(tx, {
      eventType: "usage.hold_released",
      actorSpecialistId: null,
      targetSpecialistId: rootId,
      metadata: { hold_id: holdId },
    });
    return { released: true, alreadyClosed: false };
  });
}
