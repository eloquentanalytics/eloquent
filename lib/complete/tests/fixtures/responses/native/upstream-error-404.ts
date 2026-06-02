/**
 * Canned upstream 404 from LiteLLM — model not found at the provider level.
 *
 * This is different from the service's own UnknownModelError (which fires
 * before dispatch when the model ID isn't in the registry). This 404 comes
 * from LiteLLM when the model IS in the service config but the provider
 * (e.g. OpenRouter) has removed or retired the model endpoint.
 *
 * Production example: OpenRouter returns "No endpoints found for model
 * openrouter/google/gemma-3-27b-it:free" after retiring the free tier.
 */
export const upstreamError404 = {
  status: 404,
  body: {
    error: {
      message:
        "NotFoundError: OpenrouterException - No endpoints found for model openrouter/google/gemma-3-27b-it:free",
      type: "invalid_request_error",
      param: "model",
      code: "model_not_found",
    },
  },
} as const;
