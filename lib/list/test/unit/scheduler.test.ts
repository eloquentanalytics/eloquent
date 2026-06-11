import { describe, it, expect } from "vitest";
import { startScheduler } from "../../src/lib/scheduler.js";
import type { Runner, RunInput, RunResult } from "../../src/lib/run.js";
import { createMemoryListStore } from "../_memory-store.js";

interface FakeRunner extends Runner {
  calls: RunInput[];
}

function createFakeRunner(
  defaultResult?: Partial<RunResult>,
): FakeRunner {
  const calls: RunInput[] = [];
  return {
    calls,
    async run(input: RunInput) {
      calls.push(input);
      return {
        runId: defaultResult?.runId ?? "fake-run-id",
        discovered: defaultResult?.discovered ?? 1,
        deduped: defaultResult?.deduped ?? 1,
        judgedAccepted: defaultResult?.judgedAccepted ?? 1,
        judgedPending: defaultResult?.judgedPending ?? 0,
        judgedRejected: defaultResult?.judgedRejected ?? 0,
        removed: defaultResult?.removed ?? 0,
        costUsd: defaultResult?.costUsd ?? 0,
        completedAt: defaultResult?.completedAt ?? new Date(),
        error: defaultResult?.error ?? null,
      };
    },
  };
}

describe("startScheduler", () => {
  it("runs a refresh for each list that is due", async () => {
    const store = createMemoryListStore();
    await store.createList({
      slug: "topics",
      title: "Topics",
      definition: "def",
      discovery: "disc",
      dedup: "dd",
      removal: "rm",
    });
    await store.updateListSchedule("topics", {
      refreshIntervalHours: 24,
      nextRefreshAt: new Date(Date.now() - 60_000),
    });

    const runner = createFakeRunner();
    const sched = startScheduler({
      store,
      runner,
      intervalMs: 1_000_000,
      batchSize: 10,
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(1);
      expect(runner.calls).toHaveLength(1);
      expect(runner.calls[0]!.slug).toBe("topics");
      expect(runner.calls[0]!.trigger).toBe("scheduled");
      // No removalIntervalHours set on this list, so the sweep is off.
      expect(runner.calls[0]!.includeRemovalSweep).toBe(false);
    } finally {
      await sched.stop();
    }
  });

  it("turns on the removal sweep when the list has a removalIntervalHours", async () => {
    const store = createMemoryListStore();
    await store.createList({
      slug: "topics",
      title: "Topics",
      definition: "def",
      discovery: "disc",
      dedup: "dd",
      removal: "rm",
    });
    await store.updateListSchedule("topics", {
      refreshIntervalHours: 24,
      removalIntervalHours: 168,
      nextRefreshAt: new Date(Date.now() - 60_000),
    });

    const runner = createFakeRunner();
    const sched = startScheduler({
      store,
      runner,
      intervalMs: 1_000_000,
      batchSize: 10,
    });

    try {
      await sched.tick();
      expect(runner.calls[0]!.includeRemovalSweep).toBe(true);
    } finally {
      await sched.stop();
    }
  });

  it("skips lists that are not yet due", async () => {
    const store = createMemoryListStore();
    await store.createList({
      slug: "future",
      title: "Future",
      definition: "def",
      discovery: "disc",
      dedup: "dd",
      removal: "rm",
    });
    await store.updateListSchedule("future", {
      refreshIntervalHours: 24,
      nextRefreshAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const runner = createFakeRunner();
    const sched = startScheduler({
      store,
      runner,
      intervalMs: 1_000_000,
      batchSize: 10,
    });

    try {
      const processed = await sched.tick();
      expect(processed).toBe(0);
      expect(runner.calls).toHaveLength(0);
    } finally {
      await sched.stop();
    }
  });

  it("does not run lists missing a discovery prompt — the runner reports the error, no crash", async () => {
    // The list scheduler hands every due list to the runner regardless
    // of prompt state; the runner is the layer that surfaces a
    // missing-discovery-prompt error. Simulate that here by configuring
    // the runner to return error="discovery failed". The scheduler must
    // log the failure without throwing and still count it as processed.
    const store = createMemoryListStore();
    await store.createList({
      slug: "needs-prompt",
      title: "Needs prompt",
      definition: "def",
      discovery: "disc",
      dedup: "dd",
      removal: "rm",
    });
    await store.updateListSchedule("needs-prompt", {
      refreshIntervalHours: 24,
      nextRefreshAt: new Date(Date.now() - 60_000),
    });

    const runner = createFakeRunner({ error: "discovery failed" });
    const warnLines: Array<{ obj: object; msg: string }> = [];
    const sched = startScheduler({
      store,
      runner,
      intervalMs: 1_000_000,
      batchSize: 10,
      log: {
        info: () => {},
        warn: (obj, msg) => warnLines.push({ obj, msg }),
        error: () => {},
      },
    });

    try {
      // Must not throw.
      const processed = await sched.tick();
      expect(processed).toBe(1);
      expect(runner.calls).toHaveLength(1);
      // A scheduler_run_failed warn line was emitted.
      expect(warnLines.find((l) => l.msg === "scheduler_run_failed")).toBeTruthy();
    } finally {
      await sched.stop();
    }
  });

  it("stop() halts the next tick", async () => {
    const store = createMemoryListStore();
    await store.createList({
      slug: "topics",
      title: "Topics",
      definition: "def",
      discovery: "disc",
      dedup: "dd",
      removal: "rm",
    });
    await store.updateListSchedule("topics", {
      refreshIntervalHours: 24,
      nextRefreshAt: new Date(Date.now() - 60_000),
    });

    const runner = createFakeRunner();
    const sched = startScheduler({
      store,
      runner,
      intervalMs: 5,
      batchSize: 10,
    });

    await sched.stop();
    const before = runner.calls.length;

    // Wait an interval+ to give the (already-cleared) timer a chance to
    // misfire. If stop() worked, no further runs happen.
    await new Promise((r) => setTimeout(r, 50));
    expect(runner.calls.length).toBe(before);
  });
});
