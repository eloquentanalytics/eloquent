/**
 * Canned upstream 400 from LiteLLM. Today the service has no error mapping
 * (G12) — the `tests/mocked/upstream-errors.test.ts` cases are
 * `it.todo` until that lands.
 */
export const upstreamError400 = {
  status: 400,
  body: {
    error: {
      message: "Invalid 'model' parameter: 'gpt-foo' is not a recognised model",
      type: "invalid_request_error",
      param: "model",
      code: "model_not_found",
    },
  },
} as const;
