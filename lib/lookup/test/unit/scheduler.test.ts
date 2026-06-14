import { describe, it, expect, vi } from "vitest";
import { createAssessor } from "../../src/lib/assess.js";
import { startScheduler } from "../../src/lib/scheduler.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { createFakeJobsClient } from "../_fake-jobs.js";
import type { Assessor } from "../../src/lib/assess.js";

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

    const complete = createFakeJobsClient(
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
      // The scheduler appends a freshness suffix to the stored prompt on each
      // refresh (SPEC §3.3.1/§5.1), so the assessed prompt contains the base.
      expect(complete.calls[0]!.userPrompt).toContain("What is x?");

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

    const complete = createFakeJobsClient();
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

    const complete = createFakeJobsClient();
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
    const complete = createFakeJobsClient();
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

  // -------------------------------------------------------------------------
  // Retry / skip tests (SPEC §5.1 step 5 — "On failure (3 retries), log and
  // skip until next cycle.")
  // -------------------------------------------------------------------------

  it("retries assess 3 times on persistent failure then skips the key (SPEC §5.1 step 5)", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "failing", refreshIntervalHours: 24 });
    await store.recordPrompt("failing", "Will always fail?", "hfail");
    // Seed a past assessment so nextRefreshAt is in the past (key is due).
    await store.insertAssessment({
      key: "failing",
      value: "stale",
      confidence: 0.5,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });

    // Spy on bumpNextRefreshSkipped to confirm it is called.
    const originalBump = store.bumpNextRefreshSkipped.bind(store);
    const bumpSpy = vi.fn(originalBump);
    store.bumpNextRefreshSkipped = bumpSpy;

    // Fake assessor that always fails.
    let assessCallCount = 0;
    const failingAssessor: Assessor = {
      async assess() {
        assessCallCount += 1;
        return { ok: false, error: "simulated failure" };
      },
    };

    const now = new Date();
    const sched = startScheduler({
      store,
      assessor: failingAssessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      await sched.tick(now);

      // Must have attempted exactly 3 times (MAX_ASSESS_ATTEMPTS = 3, SPEC §5.1 step 5).
      expect(assessCallCount).toBe(3);

      // Must have called bumpNextRefreshSkipped to skip the key until next cycle.
      expect(bumpSpy).toHaveBeenCalledWith("failing", now);

      // Behavioral check: the key must no longer be returned as due immediately
      // (next_refresh_at has been advanced into the future).
      const stillDue = await store.findDueKeys(now, 10);
      expect(stillDue.map((r) => r.key)).not.toContain("failing");
    } finally {
      await sched.stop();
    }
  });

  it("calls assessor only once and does NOT skip when first attempt succeeds (SPEC §5.1 step 5)", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "ok", refreshIntervalHours: 24 });
    await store.recordPrompt("ok", "What is 1+1?", "hok");
    await store.insertAssessment({
      key: "ok",
      value: "stale",
      confidence: 0.5,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });

    const originalBump = store.bumpNextRefreshSkipped.bind(store);
    const bumpSpy = vi.fn(originalBump);
    store.bumpNextRefreshSkipped = bumpSpy;

    let assessCallCount = 0;
    const successAssessor: Assessor = {
      async assess(input) {
        assessCallCount += 1;
        // Simulate a real insertion so next_refresh_at advances normally.
        const a = await store.insertAssessment({
          key: input.key,
          value: "2",
          confidence: 0.99,
          source: "llm",
          assessedAt: new Date(),
        });
        return { ok: true, assessment: a };
      },
    };

    const sched = startScheduler({
      store,
      assessor: successAssessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      await sched.tick();

      // Stopped after the very first attempt because it succeeded.
      expect(assessCallCount).toBe(1);

      // bumpNextRefreshSkipped must NOT have been called — success path bumps
      // next_refresh_at via insertAssessment, not via the skip mechanism.
      expect(bumpSpy).not.toHaveBeenCalled();
    } finally {
      await sched.stop();
    }
  });

  // -------------------------------------------------------------------------
  // Freshness suffix tests (SPEC §3.3.1 / §5.1 step 3 — scheduler appends a
  // freshness suffix so the hash differs on every refresh cycle).
  // -------------------------------------------------------------------------

  it("passes a freshness-suffixed prompt to assessor.assess on each refresh (SPEC §3.3.1/§5.1)", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "fresh-key", refreshIntervalHours: 24 });
    const basePrompt = "What is the average CPC for Google Ads?";
    await store.recordPrompt("fresh-key", basePrompt, "h-fresh");
    // Seed a past assessment so next_refresh_at is in the past (key is due).
    await store.insertAssessment({
      key: "fresh-key",
      value: "old",
      confidence: 0.8,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });

    // Fake assessor that captures the prompt it receives.
    let capturedPrompt: string | undefined;
    const capturingAssessor: Assessor = {
      async assess(input) {
        capturedPrompt = input.prompt;
        const a = await store.insertAssessment({
          key: input.key,
          value: "fresh",
          confidence: 0.9,
          source: "llm",
          assessedAt: new Date(),
        });
        return { ok: true, assessment: a };
      },
    };

    const now = new Date("2026-06-14T10:00:00.000Z");
    const sched = startScheduler({
      store,
      assessor: capturingAssessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      await sched.tick(now);

      // (a) The prompt received by assessor must contain the base prompt text.
      expect(capturedPrompt).toBeDefined();
      expect(capturedPrompt!).toContain(basePrompt);

      // (b) The prompt must contain the freshness suffix derived from `now`,
      //     making it distinct from the bare stored prompt.
      expect(capturedPrompt!).toContain(now.toISOString());

      // (c) The composite prompt must NOT equal the bare stored prompt.
      expect(capturedPrompt!).not.toBe(basePrompt);
    } finally {
      await sched.stop();
    }
  });

  it("stops retrying and does NOT skip when an attempt succeeds after initial failures (SPEC §5.1 step 5)", async () => {
    const store = createMemoryKeyStore();
    await store.upsertKey({ key: "flaky", refreshIntervalHours: 24 });
    await store.recordPrompt("flaky", "Flaky question?", "hflaky");
    await store.insertAssessment({
      key: "flaky",
      value: "stale",
      confidence: 0.5,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });

    const originalBump = store.bumpNextRefreshSkipped.bind(store);
    const bumpSpy = vi.fn(originalBump);
    store.bumpNextRefreshSkipped = bumpSpy;

    let assessCallCount = 0;
    // Fail once, succeed on the second attempt.
    const flakyAssessor: Assessor = {
      async assess(input) {
        assessCallCount += 1;
        if (assessCallCount === 1) {
          return { ok: false, error: "first attempt failed" };
        }
        const a = await store.insertAssessment({
          key: input.key,
          value: "recovered",
          confidence: 0.9,
          source: "llm",
          assessedAt: new Date(),
        });
        return { ok: true, assessment: a };
      },
    };

    const sched = startScheduler({
      store,
      assessor: flakyAssessor,
      intervalMs: 1_000_000,
      batchSize: 10,
      defaultModel: "claude-sonnet-4",
    });

    try {
      await sched.tick();

      // Broke out of the loop after 2 calls (fail, then succeed).
      expect(assessCallCount).toBe(2);

      // NOT skipped — success on attempt 2 means no bump-skipped.
      expect(bumpSpy).not.toHaveBeenCalled();
    } finally {
      await sched.stop();
    }
  });
});
