import type postgres from "postgres";
import type Stripe from "stripe";
import { emitAuditEvent, runInTx, type SqlOrTx } from "./audit.js";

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
  console.warn(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "warn",
    service: "account",
    event: "usage_rejected",
    specialist_id: specialistId,
    reason,
    ...(cap ? { cap } : {}),
    cost_mills: costMills,
  }));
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
