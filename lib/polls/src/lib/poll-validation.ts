/** Shared poll question/options validation for all entry surfaces. */

export const POLL_QUESTION_MIN_LENGTH = 10;
export const POLL_QUESTION_MAX_LENGTH = 100_000;

export type PollBodyLike = {
  question?: string;
  prompt?: string;
  options?: unknown;
};

/**
 * Validates and normalizes question (with optional `prompt` alias) and options.
 * Returns the first validation failure, or parsed values.
 */
export function parsePollInput(body: PollBodyLike): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  const question = (body.question ?? body.prompt)?.trim();
  if (!question) {
    return { ok: false, error: "question is required" };
  }
  if (question.length < POLL_QUESTION_MIN_LENGTH) {
    return { ok: false, error: "question must be at least 10 characters" };
  }
  if (question.length > POLL_QUESTION_MAX_LENGTH) {
    return { ok: false, error: `question must be at most ${POLL_QUESTION_MAX_LENGTH} characters` };
  }

  if (!body.options || !Array.isArray(body.options)) {
    return { ok: false, error: "options is required and must be an array" };
  }
  const options = body.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter((o) => o.length > 0);
  if (options.length < 2) {
    return { ok: false, error: "at least 2 non-empty options are required" };
  }
  if (options.length > 10) {
    return { ok: false, error: "at most 10 options are allowed" };
  }
  for (const opt of options) {
    if (opt.length > 200) {
      return { ok: false, error: "each option must be at most 200 characters" };
    }
  }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
    return { ok: false, error: "options must be unique" };
  }

  return { ok: true, question, options };
}

/**
 * Accumulates all question/options validation errors (for dry-run).
 */
export function collectPollInputErrors(body: PollBodyLike): string[] {
  const errors: string[] = [];
  const question = (body.question ?? body.prompt)?.trim();
  if (!question) {
    errors.push("question is required");
  } else {
    if (question.length < POLL_QUESTION_MIN_LENGTH) {
      errors.push("question must be at least 10 characters");
    }
    if (question.length > POLL_QUESTION_MAX_LENGTH) {
      errors.push(`question must be at most ${POLL_QUESTION_MAX_LENGTH} characters`);
    }
  }

  if (!body.options || !Array.isArray(body.options)) {
    errors.push("options is required and must be an array");
  } else {
    const options = body.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter((o) => o.length > 0);
    if (options.length < 2) {
      errors.push("at least 2 non-empty options are required");
    }
    if (options.length > 10) {
      errors.push("at most 10 options are allowed");
    }
    for (const opt of options) {
      if (opt.length > 200) {
        errors.push(`option "${opt.slice(0, 20)}..." exceeds 200 char limit`);
      }
    }
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      errors.push("options must be unique");
    }
  }

  return errors;
}

/** Validate already-parsed question + options (e.g. quick-poll shorthand). */
export function parseParsedPollQuestionOptions(question: string, options: string[]): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  return parsePollInput({ question, options });
}

// ---------- Limit-aware variants ----------

export interface PollValidationLimits {
  questionMaxLength?: number;
  optionMaxLength?: number;
  maxOptions?: number;
}

/** parsePollInput with optional per-theme limits (falls back to defaults). */
export function parsePollInputWithLimits(
  body: PollBodyLike,
  limits?: PollValidationLimits,
): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  const qMax = limits?.questionMaxLength ?? POLL_QUESTION_MAX_LENGTH;
  const oMax = limits?.optionMaxLength ?? 200;
  const maxOpts = limits?.maxOptions ?? 10;

  const question = (body.question ?? body.prompt)?.trim();
  if (!question) return { ok: false, error: "question is required" };
  if (question.length < POLL_QUESTION_MIN_LENGTH) return { ok: false, error: "question must be at least 10 characters" };
  if (question.length > qMax) return { ok: false, error: `question must be at most ${qMax} characters` };

  if (!body.options || !Array.isArray(body.options)) return { ok: false, error: "options is required and must be an array" };
  const options = body.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter((o) => o.length > 0);
  if (options.length < 2) return { ok: false, error: "at least 2 non-empty options are required" };
  if (options.length > maxOpts) return { ok: false, error: `at most ${maxOpts} options are allowed` };
  for (const opt of options) {
    if (opt.length > oMax) return { ok: false, error: `each option must be at most ${oMax} characters` };
  }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { ok: false, error: "options must be unique" };

  return { ok: true, question, options };
}

/** Validate already-parsed question + options with optional limits. */
export function parseParsedPollQuestionOptionsWithLimits(
  question: string,
  options: string[],
  limits?: PollValidationLimits,
): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  return parsePollInputWithLimits({ question, options }, limits);
}
