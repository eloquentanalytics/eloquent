import { describe, it, expect, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerQueueRoutes } from "../../../src/queue/routes.js";
import type { RedisQueueClient } from "../../../src/queue/client.js";
import type { QueueJob } from "../../../src/queue/types.js";

// --- Mock Client ---

function makeMockClient(jobs: Map<string, QueueJob> = new Map()) {
  return {
    enqueue: async (request: any): Promise<QueueJob> => {
      const id = "eq-test-1234";
      const now = Date.now();
      const job: QueueJob = {
        id,
        status: "pending",
        model: request.model,
        request,
        result: null,
        error: null,
        attempts: 0,
        maxAttempts: 10,
        createdAt: now,
        updatedAt: now,
        nextAttemptAt: now,
      };
      jobs.set(id, job);
      return job;
    },
    getJob: async (id: string): Promise<QueueJob | null> => {
      return jobs.get(id) ?? null;
    },
  } as unknown as RedisQueueClient;
}

// --- Helpers ---

function createTestApp(client: RedisQueueClient) {
  const app = new OpenAPIHono();
  registerQueueRoutes(app, { client });
  return app;
}

function postQueue(app: OpenAPIHono, body: unknown) {
  return app.request("/v1/queue/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getStatus(app: OpenAPIHono, id: string) {
  return app.request(`/v1/queue/status/${id}`, { method: "GET" });
}

// --- Tests ---

describe("Queue routes", () => {
  describe("POST /v1/queue/chat/completions", () => {
    it("returns 202 with queued response shape", async () => {
      const client = makeMockClient();
      const app = createTestApp(client);
      const res = await postQueue(app, {
        model: "gpt-4o",
        messages: [{ role: "user", content: "hello" }],
      });

      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.id).toMatch(/^eq-/);
      expect(json.object).toBe("chat.completion.queued");
      expect(json.model).toBe("gpt-4o");
      expect(json.status_url).toMatch(/^\/v1\/queue\/status\/eq-/);
      expect(json.choices[0].finish_reason).toBe("queued");
      expect(json.choices[0].message.role).toBe("assistant");
      expect(json.choices[0].message.content).toBe("Request queued.");
    });

    it("includes created as unix timestamp", async () => {
      const client = makeMockClient();
      const app = createTestApp(client);
      const res = await postQueue(app, {
        model: "gpt-4o",
        messages: [{ role: "user", content: "hello" }],
      });
      const json = await res.json();
      // Should be seconds, not milliseconds
      expect(json.created).toBeLessThan(Date.now());
      expect(json.created).toBeGreaterThan(1700000000);
    });
  });

  describe("GET /v1/queue/status/:id", () => {
    it("returns 202 when job is pending", async () => {
      const jobs = new Map<string, QueueJob>();
      const client = makeMockClient(jobs);
      const app = createTestApp(client);

      // Enqueue first
      await postQueue(app, {
        model: "gpt-4o",
        messages: [{ role: "user", content: "hello" }],
      });

      const res = await getStatus(app, "eq-test-1234");
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.object).toBe("chat.completion.queued");
      expect(json.status).toBe("pending");
      expect(json.attempts).toBe(0);
      expect(json.max_attempts).toBe(10);
      expect(json.choices[0].finish_reason).toBe("queued");
    });

    it("returns 200 with raw result when completed", async () => {
      const completedResult = {
        id: "chatcmpl-abc",
        object: "chat.completion",
        created: 1700000000,
        model: "gpt-4o",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "World!" },
            finish_reason: "stop",
          },
        ],
      };

      const jobs = new Map<string, QueueJob>();
      jobs.set("eq-done", {
        id: "eq-done",
        status: "completed",
        model: "gpt-4o",
        request: { model: "gpt-4o", messages: [] },
        result: completedResult as any,
        error: null,
        attempts: 1,
        maxAttempts: 10,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        nextAttemptAt: 0,
      });

      const client = makeMockClient(jobs);
      const app = createTestApp(client);

      const res = await getStatus(app, "eq-done");
      expect(res.status).toBe(200);
      const json = await res.json();
      // Returns raw ChatCompletionResponse — no wrapping
      expect(json.id).toBe("chatcmpl-abc");
      expect(json.object).toBe("chat.completion");
      expect(json.choices[0].message.content).toBe("World!");
    });

    it("returns 422 when job failed", async () => {
      const jobs = new Map<string, QueueJob>();
      jobs.set("eq-fail", {
        id: "eq-fail",
        status: "failed",
        model: "gpt-4o",
        request: { model: "gpt-4o", messages: [] },
        result: null,
        error: {
          error: {
            message: "Rate limit exceeded after 10 attempts",
            type: "rate_limit_error",
            param: null,
            code: null,
          },
        },
        attempts: 10,
        maxAttempts: 10,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        nextAttemptAt: 0,
      });

      const client = makeMockClient(jobs);
      const app = createTestApp(client);

      const res = await getStatus(app, "eq-fail");
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.error.type).toBe("rate_limit_error");
      expect(json.error.message).toContain("after 10 attempts");
    });

    it("returns 404 for unknown ID", async () => {
      const client = makeMockClient();
      const app = createTestApp(client);

      const res = await getStatus(app, "eq-nonexistent");
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.type).toBe("invalid_request_error");
    });

    it("returns 202 when job is processing", async () => {
      const jobs = new Map<string, QueueJob>();
      jobs.set("eq-proc", {
        id: "eq-proc",
        status: "processing",
        model: "gpt-4o",
        request: { model: "gpt-4o", messages: [] },
        result: null,
        error: null,
        attempts: 2,
        maxAttempts: 10,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        nextAttemptAt: 0,
      });

      const client = makeMockClient(jobs);
      const app = createTestApp(client);

      const res = await getStatus(app, "eq-proc");
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.status).toBe("processing");
      expect(json.attempts).toBe(2);
    });
  });
});
