/**
 * store-postgres-removal-sweep.test.ts — SPEC §4.4
 *
 * Verifies that `listConfirmedForRemovalSweep` rotates through ALL
 * confirmed items over successive sweeps, ordering by `last_checked_at
 * ASC NULLS FIRST` — not by `created_at` — so no item is starved.
 *
 * The bug (list D8): the pre-fix implementation orders by `created_at
 * ASC`, so the same oldest-25 items are swept every run once a list
 * has more than LIST_REMOVAL_BATCH_SIZE confirmed members.
 *
 * These tests run against real Postgres (DATABASE_URL must be set).
 * Locally: DATABASE_URL=postgresql://list:smsbot@localhost:5432/dial
 *
 * Each test uses a unique slug and cleans up via deleteList (cascade).
 *
 * Test strategy:
 *   (a) Ordering: seed N > BATCH confirmed items, some with NULL
 *       last_checked_at, some with recent timestamps. Assert the
 *       returned batch is the NULL/oldest-last-checked items.
 *   (b) Rotation: after `stampRemovalSweepChecked` marks the first
 *       batch, a second `listConfirmedForRemovalSweep` call returns a
 *       different batch — the items not yet stamped.
 *   (c) NULL-first invariant: items with NULL last_checked_at always
 *       precede items with any timestamp, even a very old one.
 *
 * These tests are RED against the pre-fix source (created_at ordering
 * returns the same "oldest by created_at" batch every time, ignoring
 * last_checked_at).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { createPostgresListStore } from "../../src/lib/store-postgres.js";

const DATABASE_URL = process.env.DATABASE_URL;

const BATCH = 5; // small batch so tests stay fast; same rotation logic as BATCH=25

describe.skipIf(!DATABASE_URL)(
  "store-postgres listConfirmedForRemovalSweep — §4.4 last_checked_at rotation",
  () => {
    let sql: ReturnType<typeof postgres>;
    let store: ReturnType<typeof createPostgresListStore>;

    const slugs: string[] = [];

    function uniqueSlug(): string {
      const id = crypto.randomUUID().slice(0, 8);
      const slug = `test-sweep-${id}`;
      slugs.push(slug);
      return slug;
    }

    async function seedList(slug: string, count: number) {
      await store.createList({
        slug,
        title: "Sweep test list",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });
      const items = [];
      for (let i = 0; i < count; i++) {
        const item = await store.insertItem({
          slug,
          label: `Item ${i.toString().padStart(3, "0")}`,
          status: "confirmed",
        });
        items.push(item);
      }
      return items;
    }

    beforeAll(() => {
      const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL!);
      sql = postgres(DATABASE_URL!, {
        ssl: isLocal ? false : { rejectUnauthorized: false },
      });
      store = createPostgresListStore(sql);
    });

    afterAll(async () => {
      for (const slug of slugs) {
        await store.deleteList(slug).catch(() => {});
      }
      await sql.end();
    });

    it("(a) ordering: NULL last_checked_at items come before recently-stamped items", async () => {
      const slug = uniqueSlug();
      const N = BATCH + 3; // N > BATCH so not all items fit in one batch

      // Seed N confirmed items (all start with NULL last_checked_at).
      const items = await seedList(slug, N);

      // Stamp the FIRST portion with a recent timestamp.
      // The remaining items (neverChecked) stay at NULL.
      const recentlyChecked = items.slice(0, Math.floor(N / 2));
      const neverChecked = items.slice(Math.floor(N / 2));

      const recentTs = new Date(Date.now() - 1000); // 1 second ago
      await store.stampRemovalSweepChecked(
        slug,
        recentlyChecked.map((i) => i.id),
        recentTs,
      );

      // Fetch a batch.
      const batch = await store.listConfirmedForRemovalSweep(slug, BATCH);
      expect(batch.length).toBe(BATCH);

      const neverCheckedIds = new Set(neverChecked.map((i) => i.id));
      const batchIds = batch.map((i) => i.id);

      // The never-checked (NULL) items should appear before any
      // recently-checked item in the batch.
      const firstRecentIdx = batchIds.findIndex((id) => !neverCheckedIds.has(id));
      const lastNullIdx = batchIds.reduceRight(
        (acc, id, idx) => (neverCheckedIds.has(id) ? idx : acc),
        -1,
      );

      // Either all returned are NULL (neverChecked >= BATCH), OR
      // every NULL item appears before every non-NULL item.
      if (firstRecentIdx !== -1 && lastNullIdx !== -1) {
        expect(lastNullIdx).toBeLessThan(firstRecentIdx);
      } else {
        // All BATCH items are from the never-checked set.
        expect(batch.every((i) => neverCheckedIds.has(i.id))).toBe(true);
      }
    });

    it("(b) rotation: after stamping the first batch, a second call returns a different batch", async () => {
      const slug = uniqueSlug();
      // Seed 2*BATCH + 2 items so both sweeps are fully non-overlapping.
      const N = BATCH * 2 + 2;
      await seedList(slug, N);

      // First sweep: all items have NULL last_checked_at.
      const firstBatch = await store.listConfirmedForRemovalSweep(slug, BATCH);
      expect(firstBatch.length).toBe(BATCH);
      const firstBatchIds = new Set(firstBatch.map((i) => i.id));

      // Stamp the first batch — they move to the back of the queue.
      await store.stampRemovalSweepChecked(
        slug,
        firstBatch.map((i) => i.id),
        new Date(),
      );

      // Second sweep: stamped items now have a recent last_checked_at,
      // so the un-stamped NULL items come first.
      const secondBatch = await store.listConfirmedForRemovalSweep(slug, BATCH);
      expect(secondBatch.length).toBe(BATCH);
      const secondBatchIds = new Set(secondBatch.map((i) => i.id));

      // The two batches must be completely disjoint — rotation works.
      const overlap = [...firstBatchIds].filter((id) => secondBatchIds.has(id));
      expect(overlap).toHaveLength(0);
    });

    it("(c) NULL-first: items with NULL last_checked_at precede items with any past timestamp", async () => {
      const slug = uniqueSlug();
      // Exactly BATCH items in each half so the assertion is clean.
      const N = BATCH * 2;
      const items = await seedList(slug, N);

      // Stamp the first half with a very old timestamp. In a
      // created_at-ordered world these would still come first (they
      // were inserted first). In the correct last_checked_at-ordered
      // world they come LAST because the second half has NULL, which
      // beats any timestamp.
      const oldTs = new Date("2020-01-01T00:00:00Z");
      const firstHalf = items.slice(0, N / 2);
      const secondHalf = items.slice(N / 2);
      await store.stampRemovalSweepChecked(
        slug,
        firstHalf.map((i) => i.id),
        oldTs,
      );

      // Fetch exactly one batch (= BATCH = half of N).
      const batch = await store.listConfirmedForRemovalSweep(slug, BATCH);
      expect(batch.length).toBe(BATCH);

      const firstHalfIds = new Set(firstHalf.map((i) => i.id));
      const secondHalfIds = new Set(secondHalf.map((i) => i.id));

      // Every returned item must be from secondHalf (NULL) because
      // secondHalf.length === BATCH exactly.
      for (const item of batch) {
        expect(secondHalfIds.has(item.id)).toBe(true);
        expect(firstHalfIds.has(item.id)).toBe(false);
      }
    });
  },
);
