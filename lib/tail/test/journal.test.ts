/**
 * Journal reader lifecycle (SPEC §2.6, §SS2.5).
 *
 * Exercises the auto-restart contract end-to-end without touching the real
 * journalctl binary: the spawner is injected via JournalReaderOptions.spawn
 * and returns a fake ChildProcess so we can drive `close` events and stdout
 * data on demand.
 *
 * Regressions covered:
 *   - bug task 70: `running` getter must flip false when the child closes.
 *   - bug task 71: reader must respawn after a close with 250ms backoff,
 *     doubling each failure, capped at 10s, and must NOT respawn after
 *     stop() is called.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { createJournalReader, type SpawnFn } from "../src/journal.js";

interface FakeChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: (signal?: string) => boolean;
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn((_signal?: string) => {
    queueMicrotask(() => child.emit("close", 0));
    return true;
  }) as unknown as (signal?: string) => boolean;
  return child;
}

/**
 * Make a spawn stub that hands out a fresh FakeChild on every call and
 * exposes the most recently spawned child for the test to drive.
 */
function makeSpawner(): {
  spawn: SpawnFn;
  spawned: FakeChild[];
  callCount: () => number;
  latest: () => FakeChild;
} {
  const spawned: FakeChild[] = [];
  const spawn: SpawnFn = vi.fn(() => {
    const child = makeFakeChild();
    spawned.push(child);
    return child as unknown as ChildProcess;
  }) as unknown as SpawnFn;
  return {
    spawn,
    spawned,
    callCount: () => spawned.length,
    latest: () => {
      const last = spawned[spawned.length - 1];
      if (!last) throw new Error("spawn was never called");
      return last;
    },
  };
}

describe("createJournalReader — running getter", () => {
  it("running flips false when the child closes", () => {
    const { spawn, latest } = makeSpawner();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      spawn,
    });

    expect(reader.running).toBe(true);
    latest().emit("close", 0);
    expect(reader.running).toBe(false);

    // Don't leave the respawn timer running after the test.
    reader.stop();
  });
});

describe("createJournalReader — auto-restart with backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("respawns after the child closes with exponential backoff (250ms, then 500ms)", () => {
    const { spawn, latest, callCount } = makeSpawner();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      spawn,
    });

    expect(callCount()).toBe(1);

    // First close → 250ms backoff
    latest().emit("close", 0);
    expect(callCount()).toBe(1);
    vi.advanceTimersByTime(249);
    expect(callCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(callCount()).toBe(2);

    // Second close (no successful read in between) → 500ms backoff
    latest().emit("close", 0);
    vi.advanceTimersByTime(499);
    expect(callCount()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(callCount()).toBe(3);

    reader.stop();
  });

  it("caps the backoff at 10s after enough consecutive failures", () => {
    const { spawn, latest, callCount } = makeSpawner();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      spawn,
    });

    // Burn through 250, 500, 1000, 2000, 4000, 8000, then the cap at 10_000.
    // Drive 7 closes; the 7th delay should be 10_000ms.
    const expectedDelays = [250, 500, 1000, 2000, 4000, 8000, 10_000];
    for (let i = 0; i < expectedDelays.length; i++) {
      latest().emit("close", 0);
      vi.advanceTimersByTime(expectedDelays[i] - 1);
      expect(callCount()).toBe(i + 1);
      vi.advanceTimersByTime(1);
      expect(callCount()).toBe(i + 2);
    }

    // One more close should still cap at 10_000, not grow further.
    latest().emit("close", 0);
    vi.advanceTimersByTime(9_999);
    expect(callCount()).toBe(expectedDelays.length + 1);
    vi.advanceTimersByTime(1);
    expect(callCount()).toBe(expectedDelays.length + 2);

    reader.stop();
  });

  it("stops cleanly when stop() is called — no respawn after close", () => {
    const { spawn, latest, callCount } = makeSpawner();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      spawn,
    });

    expect(callCount()).toBe(1);
    reader.stop();
    // stop() asks the child to die; the fake child emits close synchronously
    // via queueMicrotask. Drain microtasks then advance timers far past any
    // backoff window.
    return Promise.resolve().then(() => {
      latest().emit("close", 0); // belt + suspenders if microtask hadn't fired
      vi.advanceTimersByTime(60_000);
      expect(callCount()).toBe(1);
    });
  });

  it("resets backoff to 250ms after a successful read", () => {
    const { spawn, latest, callCount } = makeSpawner();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      spawn,
    });

    // First close → 250ms backoff, then a successful read on the respawn,
    // then another close should ALSO use 250ms (not 500ms).
    latest().emit("close", 0);
    vi.advanceTimersByTime(250);
    expect(callCount()).toBe(2);

    // Successful read on the second spawn — should reset the backoff counter.
    latest().stdout.emit("data", Buffer.from("\n"));

    latest().emit("close", 0);
    vi.advanceTimersByTime(249);
    expect(callCount()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(callCount()).toBe(3);

    reader.stop();
  });

  it("invokes onRestart with the attempt number and delay on each respawn", () => {
    const { spawn, latest } = makeSpawner();
    const onRestart = vi.fn();
    const reader = createJournalReader({
      onEntry: () => {},
      onError: () => {},
      onRestart,
      spawn,
    });

    latest().emit("close", 0);
    expect(onRestart).toHaveBeenCalledWith(1, 250);
    vi.advanceTimersByTime(250);

    latest().emit("close", 0);
    expect(onRestart).toHaveBeenLastCalledWith(2, 500);

    reader.stop();
  });
});

describe("createJournalReader — parsing still works after respawn", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("delivers entries from the respawned child to onEntry", () => {
    const entries: unknown[] = [];
    const { spawn, latest } = makeSpawner();
    const reader = createJournalReader({
      onEntry: (e) => entries.push(e),
      onError: () => {},
      spawn,
    });

    // Kill the first child, advance backoff, respawn.
    latest().emit("close", 0);
    vi.advanceTimersByTime(250);

    // Emit a parseable journald JSON line on the new child's stdout.
    const line =
      JSON.stringify({
        CONTAINER_NAME: "eloquent-complete-1",
        MESSAGE: "hello",
        __REALTIME_TIMESTAMP: "1717862400000000",
        __CURSOR: "s=abc",
        PRIORITY: "6",
      }) + "\n";
    latest().stdout.emit("data", Buffer.from(line));

    expect(entries).toHaveLength(1);
    expect((entries[0] as { service: string }).service).toBe("complete");

    reader.stop();
  });
});
