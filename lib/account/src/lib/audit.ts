import type postgres from "postgres";

/**
 * Accepts either a top-level `Sql` or a `TransactionSql` (the handle yielded
 * inside `sql.begin(...)`). Most helpers in this package take this union so
 * they can be composed inside larger transactions.
 */
export type SqlOrTx = postgres.Sql<Record<string, unknown>> | postgres.TransactionSql<Record<string, unknown>>;

/**
 * Run `fn` inside a transaction. If `sql` is already a TransactionSql, reuse
 * it (avoid an unnecessary nested savepoint). Otherwise open a new tx.
 */
export async function runInTx<T>(
  sql: SqlOrTx,
  fn: (tx: SqlOrTx) => Promise<T>,
): Promise<T> {
  if (isTopLevelSql(sql)) {
    return sql.begin(async (tx) => fn(tx)) as Promise<T>;
  }
  return fn(sql);
}

function isTopLevelSql(
  sql: SqlOrTx,
): sql is postgres.Sql<Record<string, unknown>> {
  // TransactionSql has `savepoint` but no top-level connection lifecycle;
  // `Sql` has `end`. Either probe works for type narrowing.
  return typeof (sql as { end?: unknown }).end === "function";
}

/**
 * The fixed event-type vocabulary from SPEC §2.2 audit_events.
 * Implementations may add more types (e.g. for x402 deposits, agent
 * disabling) but must keep these intact for cross-version log parsing.
 */
export type AuditEventType =
  | "specialist.created"
  | "specialist.disabled"
  | "specialist.enabled"
  | "key.issued"
  | "key.revoked"
  | "caps.updated"
  | "credit.granted"
  | "credit.reversed";

export interface AuditEventInput {
  eventType: AuditEventType | (string & {});
  actorSpecialistId?: string | null;
  targetSpecialistId?: string | null;
  metadata?: Record<string, unknown> | null;
  sourceIp?: string | null;
}

/**
 * Append a row to audit_events. SPEC §2.2 requires this run in the same
 * transaction as the state change it describes — callers pass their own
 * `postgres.Sql | postgres.TransactionSql` (a transaction handle is itself
 * a Sql), so this helper just executes a single INSERT.
 */
export async function emitAuditEvent(
  sql: SqlOrTx,
  event: AuditEventInput,
): Promise<void> {
  await sql`
    INSERT INTO audit_events (
      event_type,
      actor_specialist_id,
      target_specialist_id,
      metadata,
      source_ip
    )
    VALUES (
      ${event.eventType},
      ${event.actorSpecialistId ?? null},
      ${event.targetSpecialistId ?? null},
      ${event.metadata ? sql.json(event.metadata as postgres.JSONValue) : null},
      ${event.sourceIp ?? null}
    )
  `;
}

export interface AuditEvent {
  id: string;
  eventType: string;
  actorSpecialistId: string | null;
  targetSpecialistId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

function rowToAuditEvent(row: Record<string, unknown>): AuditEvent {
  return {
    id: row.id as string,
    eventType: row.event_type as string,
    actorSpecialistId: (row.actor_specialist_id as string) ?? null,
    targetSpecialistId: (row.target_specialist_id as string) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    createdAt: row.created_at as Date,
  };
}

export interface ListAuditEventsOpts {
  specialistId: string;
  limit?: number;
  before?: Date | string;
  eventTypes?: string[];
}

/**
 * List audit events whose actor or target equals `specialistId`. Newest first.
 * Pagination cursor: `before` (`created_at <` this instant).
 */
export async function listAuditEvents(
  sql: SqlOrTx,
  opts: ListAuditEventsOpts,
): Promise<{ events: AuditEvent[]; nextBefore: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const before = opts.before
    ? (typeof opts.before === "string" ? new Date(opts.before) : opts.before)
    : null;
  const eventTypes = opts.eventTypes && opts.eventTypes.length > 0 ? opts.eventTypes : null;

  const rows = await sql`
    SELECT id, event_type, actor_specialist_id, target_specialist_id, metadata, created_at
    FROM audit_events
    WHERE (actor_specialist_id = ${opts.specialistId} OR target_specialist_id = ${opts.specialistId})
      ${before ? sql`AND created_at < ${before}` : sql``}
      ${eventTypes ? sql`AND event_type = ANY(${eventTypes})` : sql``}
    ORDER BY created_at DESC
    LIMIT ${limit + 1}
  `;

  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(rowToAuditEvent);
  const nextBefore = hasMore && events.length > 0
    ? events[events.length - 1].createdAt.toISOString()
    : null;
  return { events, nextBefore };
}
