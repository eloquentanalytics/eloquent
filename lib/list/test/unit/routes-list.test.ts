import { describe, it, expect, beforeEach } from "vitest";
import type postgres from "postgres";
import { createListApp } from "../../src/app.js";
import type { ListStore } from "../../src/lib/store.js";
import type { Runner, RunInput, RunResult } from "../../src/lib/run.js";
import { createMemoryListStore } from "../_memory-store.js";

const BASE = "http://localhost";
const MASTER_KEY = "test-master-key";
// Must be eqk- prefixed: the shared createKeyValidator has a prefix guard
// that rejects non-eqk- tokens without a DB query (auth.md §3.2 step 1).
const NON_MASTER_KEY = "eqk-specialist-key";

/**
 * Fake postgres.Sql sufficient for the list service's auth + health
 * paths.
 *
 * createKeyValidator runs the api_keys LEFT JOIN SELECT for any token
 * that is NOT the master key. We return one row with a non-null
 * specialist_id and clean revoked/expired/disabled timestamps, so any
 * non-master eqk- bearer token passes auth as a specialist (and is
 * blocked by requireMaster on write routes).
 *
 * Row shape must match the LEFT JOIN columns in auth.md §3.2.
 *
 * Hono routes themselves never touch `db` directly; all reads/writes go
 * through the injected ListStore.
 */
function makeFakeDb(): postgres.Sql {
  const fn = ((..._args: unknown[]) => {
    return Promise.resolve([
      {
        specialist_id: "spec-1",
        revoked_at: null,
        expires_at: null,
        email: "spec@example.com",
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
  }) as unknown as postgres.Sql;
  return fn;
}

interface BuildOpts {
  store?: ListStore;
  runner?: Runner;
}

function buildApp(opts: BuildOpts = {}) {
  const store = opts.store ?? createMemoryListStore();
  const app = createListApp({
    db: makeFakeDb(),
    eloquentApiKey: MASTER_KEY,
    store,
    runner: opts.runner,
  });
  return { app, store };
}

/**
 * Minimal fake runner that mirrors the real runner's contract around run
 * record ownership: if the route hands it a pre-created `runId`
 * (option A — see SPEC §2.4), it adopts that id and finalizes that very
 * row; otherwise it inserts its own run row (the scheduler path). Either
 * way it completes the run so `GET /api/list/:slug/runs/:run_id`
 * resolves it. We don't exercise the real pipeline here — this is the
 * narrowest fake that proves the async-refresh id contract.
 */
function createFakeRunner(store: ListStore): Runner {
  return {
    async run(input: RunInput): Promise<RunResult> {
      const startedAt = new Date();
      let runId = input.runId;
      if (!runId) {
        const row = await store.insertRun({
          slug: input.slug,
          trigger: input.trigger,
        });
        runId = row.id;
      }
      await store.completeRun(runId, {
        discovered: 0,
        deduped: 0,
        judgedAccepted: 0,
        judgedPending: 0,
        judgedRejected: 0,
        removed: 0,
        costUsd: 0,
        error: null,
      });
      return {
        runId,
        discovered: 0,
        deduped: 0,
        judgedAccepted: 0,
        judgedPending: 0,
        judgedRejected: 0,
        removed: 0,
        costUsd: 0,
        startedAt,
        completedAt: new Date(),
        error: null,
      };
    },
  };
}

async function jsonRequest(
  app: ReturnType<typeof buildApp>["app"],
  method: string,
  path: string,
  opts: { body?: unknown; token?: string } = {},
): Promise<{ status: number; body: any }> {
  const init: RequestInit = { method };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.token ?? MASTER_KEY}`,
  };
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  init.headers = headers;
  const res = await app.request(`${BASE}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("list routes", () => {
  describe("GET /api/list/:slug", () => {
    it("returns 404 when the list is missing", async () => {
      const { app } = buildApp();
      const { status, body } = await jsonRequest(app, "GET", "/api/list/no-such");
      expect(status).toBe(404);
      expect(body.error).toBe("list not found");
    });
  });

  describe("POST /api/list", () => {
    it("creates a list and seeds four prompt_revisions rows", async () => {
      const { app, store } = buildApp();
      const { status, body } = await jsonRequest(app, "POST", "/api/list", {
        body: {
          slug: "topics",
          title: "Topics",
          definition: "A topic is …",
          discovery: "Find topics …",
          dedup: "Topics match when …",
          removal: "Remove a topic when …",
        },
      });
      expect(status).toBe(201);
      expect(body.list.slug).toBe("topics");
      expect(body.list.title).toBe("Topics");
      expect(body.list.active_definition_id).toBeTruthy();
      expect(body.list.active_discovery_id).toBeTruthy();
      expect(body.list.active_dedup_id).toBeTruthy();
      expect(body.list.active_removal_id).toBeTruthy();

      const revisions = await store.listPromptRevisions("topics");
      expect(revisions).toHaveLength(4);
      const kinds = new Set(revisions.map((r) => r.kind));
      expect(kinds).toEqual(new Set(["definition", "discovery", "dedup", "removal"]));
    });

    it("rejects a duplicate slug with 409", async () => {
      const { app, store } = buildApp();
      await store.createList({
        slug: "dupe",
        title: "Dupe",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });
      const { status } = await jsonRequest(app, "POST", "/api/list", {
        body: {
          slug: "dupe",
          title: "Dupe",
          definition: "d",
          discovery: "d",
          dedup: "d",
          removal: "d",
        },
      });
      expect(status).toBe(409);
    });
  });

  describe("GET /api/list/:slug (with provenance)", () => {
    it("returns confirmed items with judge_votes provenance", async () => {
      const { app, store } = buildApp();
      await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });
      const run = await store.insertRun({ slug: "topics", trigger: "manual" });
      const item = await store.insertItem({
        slug: "topics",
        label: "Quantum Sensing",
        status: "confirmed",
        discoveredByModel: "claude-sonnet-4",
        discoveryRunId: run.id,
      });
      const candidate = await store.insertCandidate({
        slug: "topics",
        runId: run.id,
        label: "Quantum Sensing",
        body: null,
        discoveredByModel: "claude-sonnet-4",
        normalizedKey: "quantum sensing",
      });
      await store.updateCandidateJudgment(
        candidate.id,
        "accept",
        3,
        0,
        0.9,
        item.id,
      );
      for (const model of ["m-a", "m-b", "m-c"]) {
        await store.insertVote({
          candidateId: candidate.id,
          model,
          verdict: "yes",
          confidence: 0.9,
          reasoning: "fake",
          inputTokens: 10,
          outputTokens: 20,
          costUsd: 0,
        });
      }

      const { status, body } = await jsonRequest(
        app,
        "GET",
        "/api/list/topics",
      );
      expect(status).toBe(200);
      expect(body.items).toHaveLength(1);
      const got = body.items[0];
      expect(got.label).toBe("Quantum Sensing");
      expect(got.status).toBe("confirmed");
      expect(got.provenance.discovered_by).toBe("claude-sonnet-4");
      expect(got.provenance.discovery_run_id).toBe(run.id);
      expect(got.provenance.judge_votes.yes).toBe(3);
      expect(got.provenance.judge_votes.no).toBe(0);
      expect(got.provenance.judge_votes.models).toEqual(
        expect.arrayContaining(["m-a", "m-b", "m-c"]),
      );
    });
  });

  describe("PATCH /api/list/:slug/prompts", () => {
    it("appends new revisions and repoints active_*_id", async () => {
      const { app, store } = buildApp();
      const before = await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "first def",
        discovery: "first disc",
        dedup: "first dd",
        removal: "first rm",
      });

      const { status, body } = await jsonRequest(
        app,
        "PATCH",
        "/api/list/topics/prompts",
        {
          body: {
            definition: "second def",
            discovery: "second disc",
          },
        },
      );
      expect(status).toBe(200);
      expect(body.list.active_definition_id).not.toBe(before.activeDefinitionId);
      expect(body.list.active_discovery_id).not.toBe(before.activeDiscoveryId);
      // The unchanged kinds keep their previous active id.
      expect(body.list.active_dedup_id).toBe(before.activeDedupId);
      expect(body.list.active_removal_id).toBe(before.activeRemovalId);

      const revisions = await store.listPromptRevisions("topics");
      // 4 originals + 2 new = 6 rows.
      expect(revisions).toHaveLength(6);
      const defRevs = revisions.filter((r) => r.kind === "definition");
      expect(defRevs.map((r) => r.prompt).sort()).toEqual(
        ["first def", "second def"].sort(),
      );
    });
  });

  describe("POST /api/list/:slug/items/:id/decision", () => {
    it("decision=accept transitions item status to confirmed and writes a positive feedback event", async () => {
      const { app, store } = buildApp();
      await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });
      const pending = await store.insertItem({
        slug: "topics",
        label: "Maybe",
        status: "pending",
      });

      const { status, body } = await jsonRequest(
        app,
        "POST",
        `/api/list/topics/items/${pending.id}/decision`,
        { body: { decision: "accept", reason: "owner says yes" } },
      );
      expect(status).toBe(200);
      expect(body.item.status).toBe("confirmed");

      // A positive feedback event was logged for this canonical item.
      const positives = await store.listRecentFeedback("topics", "positive", 10);
      expect(positives).toHaveLength(1);
      expect(positives[0]!.event.reason).toBe("owner says yes");
      expect(positives[0]!.item.canonicalId).toBe(pending.canonicalId);
    });
  });

  describe("POST /api/list/:slug/refresh (sync — SPEC §2.4)", () => {
    it("sync=true returns a response with non-null started_at (ISO timestamp)", async () => {
      const store = createMemoryListStore();
      const { app } = buildApp({ store, runner: createFakeRunner(store) });
      await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });

      const beforeCall = new Date();
      const { status, body } = await jsonRequest(
        app,
        "POST",
        "/api/list/topics/refresh",
        { body: { sync: true, include_removal_sweep: false } },
      );
      const afterCall = new Date();

      // §2.4 sync response contract: must have started_at, completed_at, run_id, and outcome fields.
      expect(status).toBe(200);
      expect(body.run_id).toBeTruthy();
      expect(typeof body.run_id).toBe("string");
      expect(body.completed_at).toBeTruthy();
      expect(typeof body.completed_at).toBe("string");

      // started_at must be a valid ISO timestamp string, NOT null.
      expect(body.started_at).toBeTruthy();
      expect(typeof body.started_at).toBe("string");

      // Parse and validate: started_at must be a valid ISO timestamp
      const startedAtDate = new Date(body.started_at);
      expect(Number.isNaN(startedAtDate.getTime())).toBe(false);

      // started_at should fall within the call window (before ≤ started_at ≤ after)
      expect(startedAtDate.getTime()).toBeGreaterThanOrEqual(beforeCall.getTime() - 1000);
      expect(startedAtDate.getTime()).toBeLessThanOrEqual(afterCall.getTime() + 1000);
    });
  });

  describe("POST /api/list/:slug/refresh (async — SPEC §2.4)", () => {
    it("returns a real, pollable run_id synchronously and the run resolves at GET /runs/:run_id", async () => {
      const store = createMemoryListStore();
      const { app } = buildApp({ store, runner: createFakeRunner(store) });
      await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });

      // Async refresh: sync omitted → defaults to async.
      const { status, body } = await jsonRequest(
        app,
        "POST",
        "/api/list/topics/refresh",
        { body: { include_removal_sweep: false } },
      );

      // §2.4 async response contract: { run_id, status: 'queued' }.
      expect(status).toBe(200);
      expect(body.status).toBe("queued");
      // The bug: the route used to return run_id: null. The id must be a
      // real, non-null run id the caller can poll immediately.
      expect(body.run_id).toBeTruthy();
      expect(typeof body.run_id).toBe("string");

      // The returned id resolves at GET /api/list/:slug/runs/:run_id —
      // i.e. the runs row exists the moment the response is sent, before
      // the async pipeline has necessarily finished.
      const fetched = await jsonRequest(
        app,
        "GET",
        `/api/list/topics/runs/${body.run_id}`,
      );
      expect(fetched.status).toBe(200);
      expect(fetched.body.run.id).toBe(body.run_id);
      expect(fetched.body.run.slug).toBe("topics");
    });

    it("async run_id matches the row eventually finalized by the runner", async () => {
      const store = createMemoryListStore();
      const { app } = buildApp({ store, runner: createFakeRunner(store) });
      await store.createList({
        slug: "topics",
        title: "Topics",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      });

      const { body } = await jsonRequest(app, "POST", "/api/list/topics/refresh", {
        body: { sync: false, include_removal_sweep: false },
      });
      const runId = body.run_id;
      expect(runId).toBeTruthy();

      // Let the setImmediate-dispatched async work flush.
      await new Promise((resolve) => setImmediate(resolve));

      // Exactly one runs row exists for this slug, and it is the id the
      // caller was handed — no orphan duplicate run from a double-insert.
      const runs = await store.listRuns("topics", { limit: 20, offset: 0 });
      expect(runs).toHaveLength(1);
      expect(runs[0]!.id).toBe(runId);
      expect(runs[0]!.completedAt).not.toBeNull();
    });
  });

  describe("auth (master vs non-master)", () => {
    it("master key bypass works", async () => {
      const { app } = buildApp();
      const { status } = await jsonRequest(app, "POST", "/api/list", {
        token: MASTER_KEY,
        body: {
          slug: "owned-by-master",
          title: "X",
          definition: "d",
          discovery: "d",
          dedup: "d",
          removal: "d",
        },
      });
      expect(status).toBe(201);
    });

    it("a non-master token gets 403 on writes", async () => {
      const { app } = buildApp();
      const { status, body } = await jsonRequest(app, "POST", "/api/list", {
        token: NON_MASTER_KEY,
        body: {
          slug: "owned-by-spec",
          title: "X",
          definition: "d",
          discovery: "d",
          dedup: "d",
          removal: "d",
        },
      });
      expect(status).toBe(403);
      expect(body.error).toBe("Master key required");
    });
  });
});
