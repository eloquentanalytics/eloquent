import type postgres from "postgres";
import { createApiKey } from "./api-keys.js";
import { emitAuditEvent, runInTx, type SqlOrTx } from "./audit.js";

export interface Specialist {
  id: string;
  ownerId: string | null;
  auth0UserId: string | null;
  email: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  walletAddress: string | null;
  disabledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function rowToSpecialist(row: Record<string, unknown>): Specialist {
  return {
    id: row.id as string,
    ownerId: (row.owner_id as string) ?? null,
    auth0UserId: (row.auth0_user_id as string) ?? null,
    email: (row.email as string) ?? null,
    stripeCustomerId: (row.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (row.stripe_subscription_id as string) ?? null,
    walletAddress: (row.wallet_address as string) ?? null,
    disabledAt: (row.disabled_at as Date) ?? null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

/**
 * Resolve a specialist to its billing root. If the row has no `owner_id`,
 * it *is* its own root. Otherwise the root is the owner. Single level only
 * — agents-of-agents are rejected at create time (SPEC §2.2).
 */
export async function resolveBillingRoot(
  sql: SqlOrTx,
  specialistId: string,
): Promise<string | null> {
  const [row] = await sql`
    SELECT id, owner_id FROM specialists WHERE id = ${specialistId} LIMIT 1
  `;
  if (!row) return null;
  return ((row.owner_id as string | null) ?? row.id) as string;
}

/**
 * Upsert a specialist by auth0_user_id. If already exists, update email.
 * On new-row insert, emits `specialist.created` (kind=owner, source=auth0)
 * inside the same transaction.
 */
export async function upsertSpecialist(
  sql: SqlOrTx,
  { auth0UserId, email }: { auth0UserId: string; email: string },
): Promise<{ specialist: Specialist; isNew: boolean }> {
  return runInTx(sql, async (tx) => {
    const [existing] = await tx`
      SELECT * FROM specialists WHERE auth0_user_id = ${auth0UserId} LIMIT 1
    `;

    if (existing) {
      const [updated] = await tx`
        UPDATE specialists
        SET email = ${email}, updated_at = now()
        WHERE id = ${existing.id}
        RETURNING *
      `;
      return { specialist: rowToSpecialist(updated), isNew: false };
    }

    const [created] = await tx`
      INSERT INTO specialists (auth0_user_id, email)
      VALUES (${auth0UserId}, ${email})
      RETURNING *
    `;
    const sourceTag = auth0UserId.startsWith("wallet|")
      ? "wallet"
      : auth0UserId.startsWith("provisioned|") ? "provision" : "auth0";
    await emitAuditEvent(tx, {
      eventType: "specialist.created",
      actorSpecialistId: created.id as string,
      targetSpecialistId: created.id as string,
      metadata: { kind: "owner", source: sourceTag },
    });
    return { specialist: rowToSpecialist(created), isNew: true };
  });
}

export async function getSpecialistById(
  sql: SqlOrTx,
  id: string,
): Promise<Specialist | null> {
  const [row] = await sql`SELECT * FROM specialists WHERE id = ${id} LIMIT 1`;
  return row ? rowToSpecialist(row) : null;
}

export async function getSpecialistByAuth0Id(
  sql: SqlOrTx,
  auth0UserId: string,
): Promise<Specialist | null> {
  const [row] = await sql`
    SELECT * FROM specialists WHERE auth0_user_id = ${auth0UserId} LIMIT 1
  `;
  return row ? rowToSpecialist(row) : null;
}

export async function getSpecialistByWallet(
  sql: SqlOrTx,
  address: string,
): Promise<Specialist | null> {
  const normalized = address.toLowerCase();
  const [row] = await sql`
    SELECT * FROM specialists WHERE wallet_address = ${normalized} LIMIT 1
  `;
  return row ? rowToSpecialist(row) : null;
}

/**
 * Create a wallet-only specialist with a synthetic auth0 ID and first API key.
 * Emits `specialist.created` (kind=owner, source=wallet) and `key.issued`.
 */
export async function createWalletSpecialist(
  sql: SqlOrTx,
  address: string,
): Promise<{ specialist: Specialist; apiKey: string }> {
  const normalized = address.toLowerCase();
  const syntheticAuth0Id = `wallet|${normalized}`;
  const walletEmail = `${normalized}@wallet.eloquentpoll.com`;

  return runInTx(sql, async (tx) => {
    const [created] = await tx`
      INSERT INTO specialists (auth0_user_id, email, wallet_address)
      VALUES (${syntheticAuth0Id}, ${walletEmail}, ${normalized})
      RETURNING *
    `;
    await emitAuditEvent(tx, {
      eventType: "specialist.created",
      actorSpecialistId: created.id as string,
      targetSpecialistId: created.id as string,
      metadata: { kind: "owner", source: "wallet" },
    });

    const keyResult = await createApiKey(tx, created.id as string, "default");
    return {
      specialist: rowToSpecialist(created),
      apiKey: keyResult.plaintextKey,
    };
  });
}

/**
 * Provision a specialist with a synthetic auth0 ID (provisioned|label).
 * If already exists, just issue a new key. Emits `specialist.created` only
 * on new insert.
 */
export async function provisionSpecialist(
  sql: SqlOrTx,
  { label, email }: { label: string; email: string },
): Promise<{ specialist: Specialist; apiKey: string; isNew: boolean }> {
  const syntheticAuth0Id = `provisioned|${label}`;

  return runInTx(sql, async (tx) => {
    const [existing] = await tx`
      SELECT * FROM specialists WHERE auth0_user_id = ${syntheticAuth0Id} LIMIT 1
    `;

    if (existing) {
      const keyResult = await createApiKey(tx, existing.id as string, label);
      return {
        specialist: rowToSpecialist(existing),
        apiKey: keyResult.plaintextKey,
        isNew: false,
      };
    }

    const [created] = await tx`
      INSERT INTO specialists (auth0_user_id, email)
      VALUES (${syntheticAuth0Id}, ${email})
      RETURNING *
    `;
    await emitAuditEvent(tx, {
      eventType: "specialist.created",
      actorSpecialistId: created.id as string,
      targetSpecialistId: created.id as string,
      metadata: { kind: "owner", source: "provision" },
    });

    const keyResult = await createApiKey(tx, created.id as string, label);

    return {
      specialist: rowToSpecialist(created),
      apiKey: keyResult.plaintextKey,
      isNew: true,
    };
  });
}

/**
 * Create an agent specialist under an existing owner. SPEC §6.2 +
 * `POST /api/specialists/agent`. Returns the new agent's row and its
 * initial API key; emits `specialist.created` (kind=agent, source=agent)
 * and `key.issued` audit events.
 *
 * Throws:
 *   - "OWNER_NOT_FOUND" if the owner id doesn't resolve.
 *   - "AGENTS_CANNOT_OWN_AGENTS" if the target owner is itself an agent.
 *   - "OWNER_DISABLED" if the target owner has `disabled_at` set.
 */
export async function createAgentSpecialist(
  sql: SqlOrTx,
  { ownerId, label, expiresInSeconds, actorSpecialistId }: {
    ownerId: string;
    label?: string;
    expiresInSeconds?: number;
    actorSpecialistId?: string | null;
  },
): Promise<{ specialist: Specialist; apiKey: string }> {
  return runInTx(sql, async (tx) => {
    const [owner] = await tx`
      SELECT id, owner_id, disabled_at FROM specialists WHERE id = ${ownerId} LIMIT 1
    `;
    if (!owner) throw new Error("OWNER_NOT_FOUND");
    if (owner.owner_id) throw new Error("AGENTS_CANNOT_OWN_AGENTS");
    if (owner.disabled_at) throw new Error("OWNER_DISABLED");

    const [created] = await tx`
      INSERT INTO specialists (owner_id)
      VALUES (${ownerId})
      RETURNING *
    `;
    await emitAuditEvent(tx, {
      eventType: "specialist.created",
      actorSpecialistId: actorSpecialistId ?? null,
      targetSpecialistId: created.id as string,
      metadata: { kind: "agent", source: "agent" },
    });

    const keyResult = await createApiKey(
      tx,
      created.id as string,
      label ?? "",
      expiresInSeconds,
      actorSpecialistId ?? null,
    );

    return {
      specialist: rowToSpecialist(created),
      apiKey: keyResult.plaintextKey,
    };
  });
}

/**
 * Set or clear per-specialist spend caps. SPEC §7.8. Emits `caps.updated`
 * with before/after metadata in the same transaction.
 */
export async function setSpendCaps(
  sql: SqlOrTx,
  specialistId: string,
  caps: {
    dailyCapCents?: number | null;
    monthlyCapCents?: number | null;
    lifetimeCapCents?: number | null;
  },
  actorSpecialistId?: string | null,
): Promise<{ dailyCapCents: number | null; monthlyCapCents: number | null; lifetimeCapCents: number | null }> {
  return runInTx(sql, async (tx) => {
    const [before] = await tx`
      SELECT daily_cap_cents, monthly_cap_cents, lifetime_cap_cents
      FROM specialists WHERE id = ${specialistId} LIMIT 1
    `;
    if (!before) throw new Error("SPECIALIST_NOT_FOUND");

    const next = {
      daily: "dailyCapCents" in caps ? caps.dailyCapCents ?? null : (before.daily_cap_cents as number | null) ?? null,
      monthly: "monthlyCapCents" in caps ? caps.monthlyCapCents ?? null : (before.monthly_cap_cents as number | null) ?? null,
      lifetime: "lifetimeCapCents" in caps ? caps.lifetimeCapCents ?? null : (before.lifetime_cap_cents as number | null) ?? null,
    };

    await tx`
      UPDATE specialists
      SET daily_cap_cents    = ${next.daily},
          monthly_cap_cents  = ${next.monthly},
          lifetime_cap_cents = ${next.lifetime},
          updated_at         = now()
      WHERE id = ${specialistId}
    `;

    await emitAuditEvent(tx, {
      eventType: "caps.updated",
      actorSpecialistId: actorSpecialistId ?? specialistId,
      targetSpecialistId: specialistId,
      metadata: {
        before: {
          daily_cap_cents: (before.daily_cap_cents as number | null) ?? null,
          monthly_cap_cents: (before.monthly_cap_cents as number | null) ?? null,
          lifetime_cap_cents: (before.lifetime_cap_cents as number | null) ?? null,
        },
        after: {
          daily_cap_cents: next.daily,
          monthly_cap_cents: next.monthly,
          lifetime_cap_cents: next.lifetime,
        },
      },
    });

    return {
      dailyCapCents: next.daily,
      monthlyCapCents: next.monthly,
      lifetimeCapCents: next.lifetime,
    };
  });
}

/**
 * Set `disabled_at = now()` if not already set. Emits `specialist.disabled`.
 * Returns `{specialist, already}` — `already=true` means the row was already
 * disabled and the call was a no-op.
 */
export async function disableSpecialist(
  sql: SqlOrTx,
  specialistId: string,
  reason?: string,
  actorSpecialistId?: string | null,
  sourceIp?: string | null,
): Promise<{ specialist: Specialist; already: boolean } | null> {
  return runInTx(sql, async (tx) => {
    const [existing] = await tx`
      SELECT * FROM specialists WHERE id = ${specialistId} LIMIT 1
    `;
    if (!existing) return null;
    if (existing.disabled_at) {
      return { specialist: rowToSpecialist(existing), already: true };
    }

    const [updated] = await tx`
      UPDATE specialists
      SET disabled_at = now(), updated_at = now()
      WHERE id = ${specialistId}
      RETURNING *
    `;
    await emitAuditEvent(tx, {
      eventType: "specialist.disabled",
      actorSpecialistId: actorSpecialistId ?? null,
      targetSpecialistId: specialistId,
      metadata: reason ? { reason } : null,
      sourceIp: sourceIp ?? null,
    });
    return { specialist: rowToSpecialist(updated), already: false };
  });
}

export async function enableSpecialist(
  sql: SqlOrTx,
  specialistId: string,
  reason?: string,
  actorSpecialistId?: string | null,
  sourceIp?: string | null,
): Promise<{ specialist: Specialist; already: boolean } | null> {
  return runInTx(sql, async (tx) => {
    const [existing] = await tx`
      SELECT * FROM specialists WHERE id = ${specialistId} LIMIT 1
    `;
    if (!existing) return null;
    if (!existing.disabled_at) {
      return { specialist: rowToSpecialist(existing), already: true };
    }

    const [updated] = await tx`
      UPDATE specialists
      SET disabled_at = NULL, updated_at = now()
      WHERE id = ${specialistId}
      RETURNING *
    `;
    await emitAuditEvent(tx, {
      eventType: "specialist.enabled",
      actorSpecialistId: actorSpecialistId ?? null,
      targetSpecialistId: specialistId,
      metadata: reason ? { reason } : null,
      sourceIp: sourceIp ?? null,
    });
    return { specialist: rowToSpecialist(updated), already: false };
  });
}
