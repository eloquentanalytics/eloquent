import type { Context } from "hono";
import type { SurfaceRegistration } from "eloquentsurfaces";
import { getTheme } from "../lib/dial/themes.js";
import { parseParsedPollQuestionOptionsWithLimits } from "../lib/poll-validation.js";
import { executePoll } from "../lib/poll-service.js";
import { quickPollSummaryLine, tryQOnlyOptions } from "../lib/quick-poll-helpers.js";
import { selectWithCriteria } from "../lib/model-selector.js";
import { log } from "../lib/logger.js";
import { db, users } from "../db.js";
import { eq } from "drizzle-orm";

const ANONYMOUS_AUTH0_ID = "anonymous|free-poll";
const ANONYMOUS_EMAIL = "free@eloquentpoll.local";

let cachedAnonymousUserId: string | null = null;

/** Get or create the well-known anonymous user for free polls. Cached per process. */
export async function getOrCreateAnonymousUser(): Promise<string> {
  if (cachedAnonymousUserId) return cachedAnonymousUserId;

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.auth0UserId, ANONYMOUS_AUTH0_ID))
    .limit(1);

  if (existing.length > 0) {
    cachedAnonymousUserId = existing[0].id;
    return cachedAnonymousUserId;
  }

  const [created] = await db
    .insert(users)
    .values({ auth0UserId: ANONYMOUS_AUTH0_ID, email: ANONYMOUS_EMAIL })
    .returning({ id: users.id });

  cachedAnonymousUserId = created.id;
  return cachedAnonymousUserId;
}

/** Reset cached anonymous user ID (for testing). */
export function _resetAnonymousUserCache(): void {
  cachedAnonymousUserId = null;
}

export const surface: SurfaceRegistration = {
  metadata: {
    pattern_id: "free_unauthenticated_quick_poll",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Free unauthenticated quick poll using open-weight models",
    user_story:
      "As an unauthenticated agent, I POST /api/poll without credentials and get a free poll result using the free theme (open-weight :free models, tighter validation limits).",
    artifacts: ["POST /api/poll (unauthenticated)"],
    detection_rule: "POST /api/poll without Authorization header",
  },
  openapi: {
    "/api/poll (free)": {
      post: {
        operationId: "quickPollFree",
        summary: "Free quick poll (no auth)",
        description:
          "Unauthenticated poll using free open-weight models. Accepts same shorthand formats as authenticated poll but with tighter limits (question: 1000 chars, options: 50 chars, max 5 options). Only the 'free' theme is allowed.",
        tags: ["Invocation"],
        security: [],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  question: { type: "string", description: "Question text (max 1000 chars)" },
                  options: { type: "array", items: { type: "string" }, description: "Answer choices (2-5, max 50 chars each)" },
                  q: { type: "string", description: "Alias for question" },
                  o: { type: "array", items: { type: "string" }, description: "Alias for options" },
                  poll: { type: "string", description: "Combined format: 'Question? [Option A, Option B]'" },
                  theme: { type: "string", enum: ["free", "free_search"], description: "Free theme name, or omit for 'free'" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Free poll result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                    answer: { type: "string", nullable: true },
                    reasoning: { type: "string" },
                    cost: { type: "number", description: "Always 0 for free polls" },
                    theme: { type: "string", description: "Always 'free'" },
                    poll_id: { type: "string", description: "Result ID (e.g. EP-2026-04-10-abc123)" },
                    result_url: { type: "string", description: "URL to fetch full result" },
                  },
                },
              },
            },
          },
          "400": { description: "Validation error" },
        },
      },
    },
  },
  // No mount — route is owned by zero_context_invocation
};

/** Handle a free unauthenticated quick poll request. Called by zero_context_invocation when no userId is set. */
export async function handleFreePoll(c: Context): Promise<Response> {
  const body = await c.req.json<{
    question?: string;
    options?: string[];
    q?: string;
    o?: string[];
    poll?: string;
    theme?: string;
  }>();

  // Only free themes are allowed for unauthenticated requests
  const themeName = body.theme ?? "free";
  let themeObj;
  try {
    themeObj = getTheme(themeName);
  } catch {
    return c.json({ error: `Unknown theme "${themeName}".` }, 400);
  }
  if (!themeObj.billing.free) {
    return c.json({ error: `Theme "${themeName}" requires authentication. Omit theme or use "free".` }, 400);
  }

  const questionRaw = (body.question ?? body.q)?.trim();
  const optionsRaw = body.options ?? body.o;

  let question: string;
  let options: string[];

  if (body.poll) {
    const match = body.poll.match(/^(.+?)\s*\[(.+)\]$/);
    if (!match) {
      return c.json({ error: "poll must be in format: 'Question? [Option A, Option B]'" }, 400);
    }
    question = match[1].trim();
    options = match[2].split(",").map((o) => o.trim()).filter((o) => o.length > 0);
  } else if (questionRaw && optionsRaw && optionsRaw.length > 0) {
    question = questionRaw;
    options = optionsRaw;
  } else if (questionRaw && (!optionsRaw || optionsRaw.length === 0)) {
    const inferred = tryQOnlyOptions(questionRaw);
    if (!inferred) {
      return c.json(
        {
          error:
            "For question-only requests, this question has no preset options. Provide { options: [...] } or { poll: \"Question? [A, B]\" }.",
        },
        400,
      );
    }
    question = questionRaw;
    options = inferred;
  } else {
    return c.json(
      { error: "Provide {question} (with optional preset), {question, options}, or {poll}" },
      400,
    );
  }

  const parsed = parseParsedPollQuestionOptionsWithLimits(question, options, themeObj.validation);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, 400);
  }

  try {
    const anonymousUserId = await getOrCreateAnonymousUser();

    // Use intelligent model selection for free polls
    // Free polls use cheap, efficient models
    let proposerOverride;
    try {
      const selectedModelIds = await selectWithCriteria({
        tags: ["quality.efficient"],
        maxInputCostPerMillion: 0.5,  // $0.50/M tokens max for free polls
        preferCheap: true,
        limit: 8,  // Smaller roster for free polls
      });

      // Convert to PresetProposer format
      proposerOverride = selectedModelIds.map((modelId) => {
        const parts = modelId.split("::");
        const snapshotId = parts[parts.length - 1] || modelId;
        const specialistId = snapshotId.replace(/-\d{8}$/, "").slice(0, 30);

        return {
          specialistId,
          modelId,
        };
      });
    } catch (err) {
      log.error({ err }, "free_poll_model_selection_failed_using_defaults");
      proposerOverride = themeObj.proposers;
    }

    const result = await executePoll({
      userId: anonymousUserId,
      email: ANONYMOUS_EMAIL,
      question: parsed.question,
      options: parsed.options,
      theme: themeName,
      proposerOverride,
      confidenceThreshold: themeObj.defaultConfidenceThreshold,
      maxCostUsd: themeObj.billing.maxCostUsd,
      surface: "free_unauthenticated_quick_poll",
    });

    return c.json({
      question: parsed.question,
      options: parsed.options,
      answer: result.winningOption,
      reasoning: quickPollSummaryLine(result),
      cost: 0,
      theme: themeName,
      poll_id: result.pollId,
      result_url: `/api/results/${result.pollId}`,
    });
  } catch (err) {
    log.error({ err }, "free_poll_execution_failed");
    return c.json({ error: "Poll execution failed" }, 500);
  }
}
