/** Canned upstream 500 from LiteLLM. See upstream-error-400.ts for context. */
export const upstreamError500 = {
  status: 500,
  body: {
    error: {
      message: "The server had an error while processing your request",
      type: "server_error",
      param: null,
      code: "internal_error",
    },
  },
} as const;
