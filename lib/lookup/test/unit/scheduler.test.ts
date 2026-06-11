import { describe, it, expect } from "vitest";
import { createAssessor } from "../../src/lib/assess.js";
import { startScheduler } from "../../src/lib/scheduler.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { createFakeCompleteClient } from "../_fake-complete.js";

describe("scheduler.tick", () => {
  it("runs an assessment for a due key with a prompt", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "k", refreshIntervalHours: 24 });
    await store.recordPrompt("k", "What is x?", "h1");
    // Bypass the auto next_refresh_at logic by inserting an old
    // assessment so we control the timeline.
    await store.insertAssessment({
      key: "k",
      value: "old",
      confidence: 1,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });

    const complete = createFakeCompleteClient(
      '{"value":"fresh","confidence":0.9,"reasoning":"r"}',
    );
    const assessor = createAssessor({ store, complete });
    const sched = startScheduler({
      store,
      assessor,
      intervalMs: 1_000_000, // never naturally ticks during the test
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(1);
      expect(complete.calls).toHaveLength(1);
      expect(complete.calls[0]!.userPrompt).toBe("What is x?");

      const history = await store.listAssessments({ key: "k", limit: 10, offset: 0 });
      expect(history[0]!.value).toBe("fresh");
    } finally {
      await sched.stop();
    }
  });

  it("skips a due key with no prompt history and bumps next_refresh_at", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "k", refreshIntervalHours: 24 });
    // Force next_refresh_at into the past without inserting an assessment.
    const past = new Date(Date.now() - 1_000);
    const k = await store.getKey("k");
    if (k) k.nextRefreshAt = past;

    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });
    const sched = startScheduler({
      store,
      assessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(0);
      expect(complete.calls).toHaveLength(0);

      // next_refresh_at should now be ~24h in the future.
      const after = await store.getKey("k");
      expect(after?.nextRefreshAt).not.toBe(null);
      expect((after!.nextRefreshAt!.getTime() - Date.now()) / 3_600_000).toBeGreaterThan(23);
    } finally {
      await sched.stop();
    }
  });

  it("does not pick up keys that are not yet due", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "future", refreshIntervalHours: 24 });
    await store.recordPrompt("future", "p", "h1");
    const k = await store.getKey("future");
    if (k) k.nextRefreshAt = new Date(Date.now() + 60 * 60 * 1000); // 1h in future

    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });
    const sched = startScheduler({
      store,
      assessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(0);
      expect(complete.calls).toHaveLength(0);
    } finally {
      await sched.stop();
    }
  });

  it("respects batchSize", async () => {
    const store = createMemoryKeyStore();
    for (const key of ["a", "b", "c"]) {
      await store.upsertKey({ key, refreshIntervalHours: 24 });
      await store.recordPrompt(key, "p", `h-${key}`);
      const k = await store.getKey(key);
      if (k) k.nextRefreshAt = new Date(Date.now() - 1_000);
    }
    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });
    const sched = startScheduler({
      store,
      assessor,
      intervalMs: 1_000_000,
      batchSize: 2,
      defaultModel: "claude-sonnet-4",
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(2);
    } finally {
      await sched.stop();
    }
  });
});
