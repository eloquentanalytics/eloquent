/**
 * Canned upstream 401 from LiteLLM — authentication failure.
 *
 * Derived from production failures where downstream provider API keys
 * (Perplexity, DeepSeek, Nvidia NIM) were expired or invalid. LiteLLM
 * wraps the provider's 401 into its own AuthenticationError envelope.
 *
 * Real production examples:
 *   - "AuthenticationError: PerplexityException - Invalid API key prov..."
 *   - "AuthenticationError: Nvidia_nimException - Error code: 401..."
 *   - "DeepseekException - Authentication Fails, Your..."
 */
export const upstreamError401 = {
  status: 401,
  body: {
    error: {
      message:
        "AuthenticationError: PerplexityException - Invalid API key provided",
      type: "authentication_error",
      param: null,
      code: null,
    },
  },
} as const;

/**
 * Variant: LiteLLM wraps a DeepSeek auth failure as a 400 BadRequestError
 * rather than a 401. This is a real LiteLLM quirk observed in production.
 */
export const upstreamErrorDeepseekAuth = {
  status: 400,
  body: {
    error: {
      message:
        'DeepseekException - {"error":{"message":"Authentication Fails, Your API key is invalid.","type":"authentication_error"}}',
      type: "invalid_request_error",
      param: null,
      code: null,
    },
  },
} as const;
