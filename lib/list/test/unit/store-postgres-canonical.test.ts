/**
 * store-postgres-canonical.test.ts — SPEC §3.2.1
 *
 * Verifies that `createPostgresListStore().listItems()` applies
 * canonical-latest semantics (DISTINCT ON canonical_id ordered by
 * created_at DESC) before the status filter, matching the memory
 * store's behaviour.
 *
 * The key invariant: after a pending → confirmed transition the old
 * pending row must NOT appear when calling listItems with status='pending'.
 * Only the newest row per canonical_id counts.
 *
 * Runs against a live Postgres when DATABASE_URL is set.
 * Locally: DATABASE_URL=postgresql://smsbot:smsbot@localhost:5432/dial
 *
 * Each test uses a unique slug derived from crypto.randomUUID() and
 * cleans up after itself via deleteList (which cascades).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { createPostgresListStore } from "../../src/lib/store-postgres.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("store-postgres listItems — canonical-latest semantics (§3.2.1)", () => {
  let sql: ReturnType<typeof postgres>;
  let store: ReturnType<typeof createPostgresListStore>;

  const slugs: string[] = [];

  function uniqueSlug(): string {
    // vitest runs in parallel but each slug is UUID-suffixed; no collision.
    const id = crypto.randomUUID().slice(0, 8);
    const slug = `test-stale-${id}`;
    slugs.push(slug);
    return slug;
  }

  beforeAll(() => {
    const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!);
    sql = postgres(DATABASE_URL!, {
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });
    store = createPostgresListStore(sql);
  });

  afterAll(async () => {
    // Clean up all lists created by this test run.
    for (const slug of slugs) {
      await store.deleteList(slug).catch(() => {});
    }
    await sql.end();
  });

  it("listItems(pending) does NOT return the old pending row after a pending→confirmed transition", async () => {
    const slug = uniqueSlug();

    await store.createList({
      slug,
      title: "Test List",
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });

    // Insert as pending.
    const pending = await store.insertItem({
      slug,
      label: "Alpha Corp",
      status: "pending",
    });

    // Sanity: the pending row appears in pending query.
    const beforeTransition = await store.listItems({ slug, status: "pending", limit: 10, offset: 0 });
    expect(beforeTransition).toHaveLength(1);
    expect(beforeTransition[0]!.status).toBe("pending");

    // Transition to confirmed (creates a new row, same canonical_id).
    await store.updateItemStatus(slug, pending.id, "confirmed");

    // After transition: listItems(pending) must return 0 rows.
    const pendingAfter = await store.listItems({ slug, status: "pending", limit: 10, offset: 0 });
    expect(pendingAfter).toHaveLength(0);
  });

  it("listItems(confirmed) returns the confirmed row after a pending→confirmed transition", async () => {
    const slug = uniqueSlug();

    await store.createList({
      slug,
      title: "Test List",
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });

    const pending = await store.insertItem({
      slug,
      label: "Beta Labs",
      status: "pending",
    });

    await store.updateItemStatus(slug, pending.id, "confirmed");

    const confirmedItems = await store.listItems({ slug, status: "confirmed", limit: 10, offset: 0 });
    expect(confirmedItems).toHaveLength(1);
    expect(confirmedItems[0]!.status).toBe("confirmed");
    expect(confirmedItems[0]!.canonicalId).toBe(pending.canonicalId);
    expect(confirmedItems[0]!.label).toBe("Beta Labs");
  });

  it("listItems(all) returns only the newest row per canonical_id, not both the old pending and new confirmed rows", async () => {
    const slug = uniqueSlug();

    await store.createList({
      slug,
      title: "Test List",
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });

    const pending = await store.insertItem({
      slug,
      label: "Gamma Systems",
      status: "pending",
    });

    await store.updateItemStatus(slug, pending.id, "confirmed");

    // With status='all' we still only get one row per canonical_id.
    const all = await store.listItems({ slug, status: "all", limit: 10, offset: 0 });
    expect(all).toHaveLength(1);
    expect(all[0]!.status).toBe("confirmed");
    expect(all[0]!.canonicalId).toBe(pending.canonicalId);
  });

  it("listItems correctly handles multiple canonical_ids: each shows only its current (newest) row", async () => {
    const slug = uniqueSlug();

    await store.createList({
      slug,
      title: "Test List",
      definition: "d",
      discovery: "d",
      dedup: "d",
      removal: "d",
    });

    // Entity A: pending → confirmed
    const itemA = await store.insertItem({ slug, label: "Entity A", status: "pending" });
    await store.updateItemStatus(slug, itemA.id, "confirmed");

    // Entity B: stays pending
    await store.insertItem({ slug, label: "Entity B", status: "pending" });

    // pending query must return only Entity B.
    const pendingItems = await store.listItems({ slug, status: "pending", limit: 10, offset: 0 });
    expect(pendingItems).toHaveLength(1);
    expect(pendingItems[0]!.label).toBe("Entity B");

    // confirmed query must return only Entity A.
    const confirmedItems = await store.listItems({ slug, status: "confirmed", limit: 10, offset: 0 });
    expect(confirmedItems).toHaveLength(1);
    expect(confirmedItems[0]!.label).toBe("Entity A");

    // all query must return exactly 2 rows (one per canonical_id).
    const allItems = await store.listItems({ slug, status: "all", limit: 10, offset: 0 });
    expect(allItems).toHaveLength(2);
  });
});
