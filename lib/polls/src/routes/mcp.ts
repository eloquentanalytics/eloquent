import { Hono } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { db, epResults, epInputs } from "../db.js";
import { eq } from "drizzle-orm";
import { getSpecialistById } from "../lib/account-billing-reads.js";
import { accountClient, pollsAuth } from "../lib/auth-instances.js";
import { executePoll, InsufficientBalanceError } from "../lib/poll-service.js";
import { log } from "../lib/logger.js";

const mcp = new Hono();
const mcpLog = log.child({ route: "mcp" });

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "eloquent-poll",
    version: "1.0.0",
  });

  // Tool 1: poll_question
  server.registerTool("poll_question", {
    description: "Submit a poll question with discrete options. AI models vote on their preferred option using First Past the Post.",
    inputSchema: {
      question: z.string().min(10).max(100_000).describe("The question to poll models on"),
      options: z.array(z.string().min(1).max(200)).min(2).max(10).describe("The options to vote on (2-10 choices)"),
      poll_type: z.enum(["fptp"]).optional().describe("Poll type (default: fptp)"),
      preset: z.string().optional().describe("Tag-based model preset (e.g. generalist, efficient, frontier_quality, code_specialist)"),
      confidence_threshold: z.number().min(0).max(1).optional().describe("Confidence threshold for early termination (0-1, default: 0.95)"),
      max_cost_usd: z.number().positive().optional().describe("Maximum cost in USD (default: 1.00)"),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  }, async ({ question, options, poll_type, preset, confidence_threshold, max_cost_usd }, extra) => {
    const userId = (extra as { authInfo?: { extra?: { userId?: string } } }).authInfo?.extra?.userId;
    if (!userId) {
      return { content: [{ type: "text" as const, text: "Authentication required." }], isError: true };
    }

    // Look up specialist email from account schema
    const specialist = await getSpecialistById(userId);

    if (!specialist) {
      return { content: [{ type: "text" as const, text: "User not found." }], isError: true };
    }
    const user = { email: specialist.email };

    try {
      const result = await executePoll({
        userId,
        email: user.email,
        question,
        options,
        pollType: poll_type,
        preset,
        confidenceThreshold: confidence_threshold,
        maxCostUsd: max_cost_usd,
        surface: "mcp_tool_surface",
      });

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            poll_id: result.pollId,
            status: result.status,
            outcome: result.outcome,
            poll_type: result.pollType,
            winning_option: result.winningOption,
            is_tie: result.isTie,
            confidence_threshold: result.confidenceThreshold,
            max_cost_usd: result.maxCostUsd,
            early_terminated: result.earlyTerminated,
            termination_reason: result.terminationReason,
            models_skipped: result.modelsSkipped,
            tally: result.tally,
            votes: result.votes.map((v) => ({
              model_id: v.model_id,
              chosen_option: v.chosen_option,
            })),
            models_succeeded: result.modelsSucceeded,
            models_requested: result.modelsRequested,
            total_ms: result.timing.total_ms,
            total_cost: result.costs.total_estimated_cost,
          }, null, 2),
        }],
      };
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        return { content: [{ type: "text" as const, text: err.message }], isError: true };
      }
      mcpLog.error({ err, specialist_id: userId }, "mcp_poll_error");
      return {
        content: [{ type: "text" as const, text: "Poll execution failed" }],
        isError: true,
      };
    }
  });

  // Tool 2: get_poll_result
  server.registerTool("get_poll_result", {
    description: "Retrieve a previous poll result by its ID (e.g. EP-2026-03-22-abc123)",
    inputSchema: {
      result_id: z.string().describe("The poll result ID"),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  }, async ({ result_id }) => {
    const rows = await db
      .select()
      .from(epResults)
      .where(eq(epResults.resultId, result_id))
      .limit(1);

    if (rows.length === 0) {
      return { content: [{ type: "text" as const, text: "Result not found." }], isError: true };
    }

    const row = rows[0];

    // Get question and options from inputs
    const inputs = await db
      .select({ prompt: epInputs.prompt, options: epInputs.options })
      .from(epInputs)
      .where(eq(epInputs.id, row.inputId))
      .limit(1);

    const input = inputs[0];

    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({
          poll_id: row.resultId,
          status: row.status,
          question: input?.prompt ?? null,
          options: input?.options ?? [],
          poll_type: row.pollType,
          winning_option: row.winningOption,
          is_tie: row.isTie,
          early_terminated: row.earlyTerminated,
          termination_reason: row.terminationReason,
          models_skipped: row.modelsSkipped,
          tally: row.tally,
          votes: row.votes,
          models_requested: row.modelsRequested,
          models_succeeded: row.modelsSucceeded,
          created_at: row.createdAt,
        }, null, 2),
      }],
    };
  });

  // Tool 3: get_balance
  server.registerTool("get_balance", {
    description: "Check your remaining account balance",
    inputSchema: {},
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  }, async (_args, extra) => {
    const userId = (extra as { authInfo?: { extra?: { userId?: string } } }).authInfo?.extra?.userId;
    if (!userId) {
      return { content: [{ type: "text" as const, text: "Authentication required." }], isError: true };
    }

    const { balance_cents, usage_cents } = await accountClient.getBalance(userId) as {
      balance_cents: number;
      usage_cents: number;
    };
    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({
          balance_cents,
          balance: `$${(balance_cents / 100).toFixed(2)}`,
          usage_cents,
        }),
      }],
    };
  });

  return server;
}

// MCP endpoint using streamable HTTP transport
mcp.post("/api/mcp", async (c) => {
  // Validate the Bearer key through the shared eloquentsurfaces/auth
  // KeyValidator (SPEC §1.1) — the eqk- prefix guard + LEFT-JOIN gates +
  // delegated touchLastUsed all live in the validator now.
  const authHeader = c.req.header("Authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : "";
  const result = token ? await pollsAuth.validator.validate(token) : null;

  if (!result) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // Stateless
  });

  // Inject auth info into transport
  (transport as unknown as { _authInfo: unknown })._authInfo = {
    extra: { userId: result.specialistId },
  };

  await server.connect(transport);

  // Convert Hono request to Node-like req/res for the transport
  const body = await c.req.json();

  // Create a simple response capture
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let responseBody = "";

  const fakeRes = {
    writeHead: (code: number, hdrs?: Record<string, string>) => {
      statusCode = code;
      if (hdrs) Object.assign(headers, hdrs);
      return fakeRes;
    },
    setHeader: (name: string, value: string) => { headers[name] = value; },
    getHeader: (name: string) => headers[name],
    write: (chunk: string) => { responseBody += chunk; return true; },
    end: (chunk?: string) => { if (chunk) responseBody += chunk; },
    on: () => fakeRes,
  };

  const fakeReq = {
    method: "POST",
    headers: Object.fromEntries(c.req.raw.headers.entries()),
    body,
  };

  await transport.handleRequest(fakeReq as never, fakeRes as never, body);
  await server.close();

  return new Response(responseBody, {
    status: statusCode,
    headers: { "Content-Type": headers["Content-Type"] || "application/json", ...headers },
  });
});

export { mcp };
