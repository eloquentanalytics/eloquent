import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { handleChatCompletion, type HandlerDeps } from "../../../src/handler.js";
import { scriptedBraveBackend } from "../../helpers/mock-brave.js";
import { TtlLru } from "../../../src/search/cache.js";
import { CapturingPool } from "../jobs/_pool.js";
import type { ChatCompletionRequest, ChatMessage } from "../../../src/types.js";
import type { SearchResult } from "../../../src/search/types.js";

// A pool that answers the postJob INSERT (and the subsequent
// waitForTerminal SELECT) with a `delivered` row built from the request
// that was actually inserted. This lets the wiring test inspect the
// stored `request_json` — i.e. exactly what a worker would later claim.
function deliveringPool(): {
  pool: Pool;
  capturedRequest(): ChatCompletionRequest | undefined;
} {
  let inserted: ChatCompletionRequest | undefined;
  const pool = new CapturingPool((q) => {
    if (q.text.includes("INSERT INTO jobs")) {
      // $5 is request_json in the INSERT column list.
      inserted = q.values[4] as ChatCompletionRequest;
      const row = {
        id: "job-1",
        caller_specialist_id: q.values[0],
        specialist_id: q.values[1],
        idempotency_key: q.values[2],
        request_hash: q.values[3],
        request_json: inserted,
        status: "delivered",
        claimed_at: null,
        claim_expires_at: null,
        claim_heartbeat_at: null,
        result_json: { id: "r", object: "chat.completion", created: 0, model: "m", choices: [] },
        error_json: null,
        deadline_at: new Date(Date.now() + 60_000),
        created_at: new Date(),
        updated_at: new Date(),
      };
      return { rows: [row], rowCount: 1 };
    }
    if (/SELECT \* FROM jobs WHERE id/.test(q.text)) {
      const row = {
        id: "job-1",
        caller_specialist_id: "caller",
        specialist_id: "worker",
        idempotency_key: null,
        request_hash: "h",
        request_json: inserted ?? { model: "m", messages: [] },
        status: "delivered",
        claimed_at: null,
        claim_expires_at: null,
        claim_heartbeat_at: null,
        result_json: { id: "r", object: "chat.completion", created: 0, model: "m", choices: [] },
        error_json: null,
        deadline_at: new Date(Date.now() + 60_000),
        created_at: new Date(),
        updated_at: new Date(),
      };
      return { rows: [row], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return {
    pool: pool as unknown as Pool,
    capturedRequest: () => inserted,
  };
}

function baseDeps(pool: Pool, extra: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    pool,
    waitBudgetMs: 1_000,
    pollIntervalMs: 5,
    jobDeadlineMs: 60_000,
    // A per-call cache so the module-level default cache in executor.ts does
    // not leak results between independent wiring cases.
    ...(extra.searchBackend
      ? { searchCache: new TtlLru<SearchResult[]>(16, 60_000) }
      : {}),
    ...extra,
  };
}

function searchRequest(): ChatCompletionRequest {
  return {
    model: "m",
    messages: [{ role: "user", content: "What is the weather in Paris?" }],
    web_search_options: { search_context_size: "high" },
  };
}

function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const c = messages[i].content;
      return typeof c === "string" ? c : c.map((p) => p.text).join("");
    }
  }
  return "";
}

const RESULTS: SearchResult[] = [
  { url: "https://a.example.com/", title: "A", snippet: "alpha" },
  { url: "https://b.example.com/", title: "B", snippet: "beta" },
];

describe("handleChatCompletion synthetic-search wiring (§5.4/§5.5)", () => {
  it("when a searchBackend is configured and the caller asked for search, folds results into the stored request and strips web_search_options", async () => {
    const backend = scriptedBraveBackend({ fixed: RESULTS });
    const { pool, capturedRequest } = deliveringPool();

    await handleChatCompletion(
      {
        request: searchRequest(),
        callerSpecialistId: "caller",
        specialistId: "worker",
        idempotencyKey: null,
      },
      baseDeps(pool, { searchBackend: backend }),
    );

    // Brave was called exactly once at the post boundary.
    expect(backend.callCount()).toBe(1);

    const stored = capturedRequest();
    expect(stored).toBeDefined();
    // The native-search field is stripped from what the worker will claim.
    expect(stored!.web_search_options).toBeUndefined();
    // A grounding system message was injected.
    const sys = stored!.messages.filter((m) => m.role === "system");
    expect(sys.length).toBe(1);
    expect(typeof sys[0].content === "string" && sys[0].content.includes("<search_usage>")).toBe(true);
    // The last user message carries the results prelude.
    const last = lastUserText(stored!.messages);
    expect(last.startsWith("<search_results")).toBe(true);
    expect(last).toContain("What is the weather in Paris?");
  });

  it("activates on a web_search-typed tool with no web_search_options", async () => {
    const backend = scriptedBraveBackend({ fixed: RESULTS });
    const { pool, capturedRequest } = deliveringPool();

    await handleChatCompletion(
      {
        request: {
          model: "m",
          messages: [{ role: "user", content: "latest news" }],
          tools: [{ type: "web_search" }],
        },
        callerSpecialistId: "caller",
        specialistId: "worker",
        idempotencyKey: null,
      },
      baseDeps(pool, { searchBackend: backend }),
    );

    expect(backend.callCount()).toBe(1);
    const stored = capturedRequest();
    expect(stored!.tools?.some((t) => t.type === "web_search")).not.toBe(true);
  });

  it("does NOT run search when no searchBackend is configured — web_search_options passes through verbatim", async () => {
    const { pool, capturedRequest } = deliveringPool();

    await handleChatCompletion(
      {
        request: searchRequest(),
        callerSpecialistId: "caller",
        specialistId: "worker",
        idempotencyKey: null,
      },
      baseDeps(pool), // no searchBackend
    );

    const stored = capturedRequest();
    expect(stored).toBeDefined();
    // Untouched: web_search_options survives to the worker.
    expect(stored!.web_search_options).toEqual({ search_context_size: "high" });
    // No grounding system message injected.
    expect(stored!.messages.filter((m) => m.role === "system").length).toBe(0);
  });

  it("does NOT run search when the caller did not ask for it, even with a backend", async () => {
    const backend = scriptedBraveBackend({ fixed: RESULTS });
    const { pool, capturedRequest } = deliveringPool();

    await handleChatCompletion(
      {
        request: { model: "m", messages: [{ role: "user", content: "hi" }] },
        callerSpecialistId: "caller",
        specialistId: "worker",
        idempotencyKey: null,
      },
      baseDeps(pool, { searchBackend: backend }),
    );

    expect(backend.callCount()).toBe(0);
    const stored = capturedRequest();
    expect(stored!.messages.filter((m) => m.role === "system").length).toBe(0);
  });

  it("never fails the sync facade when the backend throws — folds the empty-note fallback instead", async () => {
    const backend = scriptedBraveBackend({ throws: new Error("brave down") });
    const { pool, capturedRequest } = deliveringPool();

    const result = await handleChatCompletion(
      {
        request: searchRequest(),
        callerSpecialistId: "caller",
        specialistId: "worker",
        idempotencyKey: null,
      },
      baseDeps(pool, { searchBackend: backend }),
    );

    // The job still delivered — the search hiccup did not surface.
    expect(result.job.status).toBe("delivered");
    const stored = capturedRequest();
    const sys = stored!.messages.filter((m) => m.role === "system");
    expect(sys.length).toBe(1);
    expect(
      typeof sys[0].content === "string" &&
        sys[0].content.includes("Web search was attempted"),
    ).toBe(true);
  });
});
