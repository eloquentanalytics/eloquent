/**
 * SPEC §5.2.4 — request-body contract for the OpenAI chat-completions
 * surface. Drives the LIVE endpoints (real createApp / registerClientJobRoutes
 * with a master bearer and a CapturingPool) — not the schema in isolation —
 * so the assertions are wire-level: what status does a caller actually get?
 *
 * Two surfaces share the contract (SPEC §5.2.4): POST /v1/chat/completions
 * (sync facade, server.ts) and POST /v1/jobs (async submit, jobs-routes.ts).
 * Both run the same request validation before posting a job.
 *
 *   - Accepted shapes (string content, {type,text}[] content parts, all four
 *     roles, tool_calls/tool_choice/web_search_options/reasoning_effort,
 *     temperature/max_tokens/stream) → the request is accepted (2xx; here
 *     202 because the mocked worker never delivers within the wait budget).
 *   - Unknown top-level key → 422 (the conservative-rejection mandate).
 *   - Malformed / missing / wrong-typed required field → 422.
 *   - Nested provider-specific fields survive (passthrough).
 *
 * The pre-restoration schema was `.passthrough()`, so the unknown-top-level-key
 * and several malformed cases are RED until src lands the §5.2.4 gate.
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createApp } from "../../src/server.js";
import { registerClientJobRoutes } from "../../src/jobs-routes.js";
import { CapturingPool } from "../unit/jobs/_pool.js";

const MASTER_KEY = "eqk-test-master";
const MASTER_CALLER_ID = randomUUID();
const SPECIALIST_ID = randomUUID();

// ---------------------------------------------------------------------------
// Live sync facade: real createApp, master bearer short-circuits the validator
// (no db needed), a CapturingPool whose INSERT returns a pending row that never
// reaches terminal, so an ACCEPTED request lands on 202 (pending envelope).
// A REJECTED request 422s at validation, before any pool call.
// ---------------------------------------------------------------------------

function pendingRowPool(): CapturingPool {
  const now = new Date();
  const row = {
    id: randomUUID(),
    caller_specialist_id: MASTER_CALLER_ID,
    specialist_id: SPECIALIST_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: { model: "m" },
    status: "pending",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: null,
    deadline_at: new Date(now.getTime() + 600_000),
    created_at: now,
    updated_at: now,
  };
  return new CapturingPool(({ text }) => {
    if (/^INSERT INTO jobs/i.test(text)) return { rows: [row], rowCount: 1 };
    if (/SELECT \* FROM jobs WHERE id/i.test(text)) return { rows: [row], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
}

function syncApp() {
  return createApp(
    {
      pool: pendingRowPool() as never,
      waitBudgetMs: 30, // tiny budget → 202 fast on an accepted request
      pollIntervalMs: 10,
      jobDeadlineMs: 600_000,
      eloquentApiKey: MASTER_KEY,
    },
    { masterCallerSpecialistId: MASTER_CALLER_ID },
  );
}

async function postChat(body: unknown): Promise<Response> {
  return syncApp().request("/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${MASTER_KEY}`,
    },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// Live async submit: registerClientJobRoutes with a stub eqAuth middleware
// (the §5.2.4 validation is on the route, independent of auth). An accepted
// request → 202; a rejected request → 422.
// ---------------------------------------------------------------------------

function submitApp() {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("eqAuth", {
      specialistId: MASTER_CALLER_ID,
      email: null,
      isMaster: false,
      isOwner: false,
      method: "bearer",
    });
    await next();
  });
  const now = new Date();
  const inserted = {
    id: randomUUID(),
    caller_specialist_id: MASTER_CALLER_ID,
    specialist_id: SPECIALIST_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: { model: "m" },
    status: "pending",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: null,
    deadline_at: new Date(now.getTime() + 600_000),
    created_at: now,
    updated_at: now,
  };
  const pool = new CapturingPool(({ text }) =>
    /^INSERT INTO jobs/i.test(text)
      ? { rows: [inserted], rowCount: 1 }
      : { rows: [], rowCount: 0 },
  );
  registerClientJobRoutes(app, { pool: pool as never, jobDeadlineMs: 600_000 });
  return app;
}

async function postSubmit(body: unknown): Promise<Response> {
  return submitApp().request("/v1/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A minimal valid request body, overridable. */
function validBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: "gpt-4.1-nano",
    specialist_id: SPECIALIST_ID,
    messages: [{ role: "user", content: "hello" }],
    ...over,
  };
}

const ACCEPTED = 202; // both surfaces accept → pending envelope
const REJECTED = 422; // §5.2.4 schematic rejection

// ===========================================================================
// Accepted request shapes — every one must pass validation (→ 202 pending)
// ===========================================================================

describe("§5.2.4 accepted request shapes — POST /v1/chat/completions", () => {
  it("accepts plain string content", async () => {
    const res = await postChat(validBody());
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts {type,text}[] content-part arrays", async () => {
    const res = await postChat(
      validBody({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Solve: 2+2." },
              { type: "text", text: " Show your work." },
            ],
          },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts a content part with extra passthrough keys (nested passthrough)", async () => {
    const res = await postChat(
      validBody({
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", text: "", image_url: { url: "data:..." } },
            ],
          },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts the system role", async () => {
    const res = await postChat(
      validBody({
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "go" },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts the assistant role with tool_calls and no content", async () => {
    const res = await postChat(
      validBody({
        messages: [
          { role: "user", content: "go" },
          {
            role: "assistant",
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "ping", arguments: "{}" } },
            ],
          },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts the tool role with a tool_call_id", async () => {
    const res = await postChat(
      validBody({
        messages: [
          { role: "user", content: "go" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "ping", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: "pong" },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts tools[] passthrough", async () => {
    const res = await postChat(
      validBody({
        tools: [
          {
            type: "function",
            function: { name: "ping", parameters: { type: "object", properties: {} } },
          },
        ],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts tool_choice passthrough", async () => {
    const res = await postChat(
      validBody({ tool_choice: { type: "function", function: { name: "ping" } } }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts web_search_options passthrough", async () => {
    const res = await postChat(
      validBody({ web_search_options: { search_context_size: "high" } }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts reasoning_effort in the enum", async () => {
    for (const effort of ["none", "low", "medium", "high"]) {
      const res = await postChat(validBody({ reasoning_effort: effort }));
      expect(res.status, `reasoning_effort=${effort}`).toBe(ACCEPTED);
    }
  });

  it("accepts temperature, max_tokens, and stream", async () => {
    const res = await postChat(
      validBody({ temperature: 0.42, max_tokens: 256, stream: false }),
    );
    expect(res.status).toBe(ACCEPTED);
  });

  it("accepts a message-level passthrough field (nested passthrough)", async () => {
    const res = await postChat(
      validBody({
        messages: [{ role: "user", content: "go", custom_provider_hint: "x" }],
      }),
    );
    expect(res.status).toBe(ACCEPTED);
  });
});

// ===========================================================================
// Rejected request shapes — unknown top-level key + malformed bodies (→ 422)
// ===========================================================================

describe("§5.2.4 unknown top-level key rejection — POST /v1/chat/completions", () => {
  it("rejects an unrecognized top-level key (typo'd model)", async () => {
    const res = await postChat(validBody({ mdoel: "gpt-4.1-nano" }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects an unrecognized top-level key (frequency_penality typo)", async () => {
    const res = await postChat(validBody({ frequency_penality: 0.5 }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects an arbitrary unknown top-level extension", async () => {
    const res = await postChat(validBody({ totally_made_up_field: true }));
    expect(res.status).toBe(REJECTED);
  });

  it("carries the OpenAI error envelope on the 422", async () => {
    const res = await postChat(validBody({ unknown_key: 1 }));
    expect(res.status).toBe(REJECTED);
    const body = (await res.json()) as { error?: { message?: unknown; type?: unknown } };
    expect(typeof body.error?.message).toBe("string");
    expect(typeof body.error?.type).toBe("string");
  });
});

describe("§5.2.4 malformed-body rejection — POST /v1/chat/completions", () => {
  it("rejects a missing model", async () => {
    const res = await postChat({
      specialist_id: SPECIALIST_ID,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a missing messages array", async () => {
    const res = await postChat({ model: "m", specialist_id: SPECIALIST_ID });
    expect(res.status).toBe(REJECTED);
  });

  it("rejects an empty messages array", async () => {
    const res = await postChat(validBody({ messages: [] }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects messages that is not an array", async () => {
    const res = await postChat(validBody({ messages: "nope" }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a message role outside the four-role enum", async () => {
    const res = await postChat(
      validBody({ messages: [{ role: "developer", content: "hi" }] }),
    );
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a content part missing text", async () => {
    const res = await postChat(
      validBody({ messages: [{ role: "user", content: [{ type: "text" }] }] }),
    );
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a non-uuid specialist_id", async () => {
    const res = await postChat(validBody({ specialist_id: "not-a-uuid" }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a missing specialist_id", async () => {
    const res = await postChat({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.status).toBe(REJECTED);
  });

  it("rejects reasoning_effort outside the enum", async () => {
    const res = await postChat(validBody({ reasoning_effort: "extreme" }));
    expect(res.status).toBe(REJECTED);
  });
});

// ===========================================================================
// Same contract on the async submit surface (POST /v1/jobs)
// ===========================================================================

describe("§5.2.4 request contract is shared by POST /v1/jobs", () => {
  it("accepts a valid body (202)", async () => {
    const res = await postSubmit(validBody());
    expect(res.status).toBe(202);
  });

  it("accepts {type,text}[] content parts (202)", async () => {
    const res = await postSubmit(
      validBody({
        messages: [{ role: "user", content: [{ type: "text", text: "x" }] }],
      }),
    );
    expect(res.status).toBe(202);
  });

  it("rejects an unknown top-level key (422)", async () => {
    const res = await postSubmit(validBody({ bogus_top_level: 1 }));
    expect(res.status).toBe(REJECTED);
  });

  it("rejects a message role outside the enum (422)", async () => {
    const res = await postSubmit(
      validBody({ messages: [{ role: "robot", content: "hi" }] }),
    );
    expect(res.status).toBe(REJECTED);
  });

  it("rejects an empty messages array (422)", async () => {
    const res = await postSubmit(validBody({ messages: [] }));
    expect(res.status).toBe(REJECTED);
  });
});
