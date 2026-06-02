/** Canned upstream 429 from LiteLLM. See upstream-error-400.ts for context. */
export const upstreamError429 = {
  status: 429,
  body: {
    error: {
      message: "Rate limit reached for requests",
      type: "rate_limit_error",
      param: null,
      code: "rate_limit_exceeded",
    },
  },
} as const;
