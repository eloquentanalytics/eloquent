import type {
  ChatCompletionRequest,
  CapabilityFlags,
  Capabilities,
  ModelProfile,
} from "./types.js";

/** Resolve sparse Capabilities to full CapabilityFlags (missing = false). */
export function resolveFlags(caps: Capabilities): CapabilityFlags {
  return {
    search: caps.search ?? false,
    reasoning: caps.reasoning ?? false,
    tools: caps.tools ?? false,
  };
}

/**
 * Detect which capabilities a request is asking for.
 */
export function detectCapabilities(
  request: ChatCompletionRequest
): CapabilityFlags {
  const search = detectSearch(request);
  const reasoning = detectReasoning(request);
  const tools = detectTools(request);
  return { search, reasoning, tools };
}

function detectSearch(request: ChatCompletionRequest): boolean {
  if (request.web_search_options) return true;
  if (request.tools?.some((t) => t.type === "web_search")) return true;
  return false;
}

function detectReasoning(request: ChatCompletionRequest): boolean {
  if (!request.reasoning_effort) return false;
  return request.reasoning_effort !== "none";
}

function detectTools(request: ChatCompletionRequest): boolean {
  return !!request.tools?.some((t) => t.type === "function");
}

const CAP_NAMES: (keyof CapabilityFlags)[] = ["search", "reasoning", "tools"];

/**
 * Check compatibility between a request's capabilities and a model profile.
 *
 * required: true  = capability must be on in the request
 * required: false = capability must be off in the request
 * missing          = optional, either is fine
 */
export function isCompatible(
  requested: CapabilityFlags,
  profile: ModelProfile
): boolean {
  return getCompatibilityErrors(requested, profile).length === 0;
}

/**
 * Validate compatibility, throwing with details on failure.
 */
export function validateCompatibility(
  requested: CapabilityFlags,
  profile: ModelProfile
): void {
  const errors = getCompatibilityErrors(requested, profile);
  if (errors.length > 0) {
    throw new IncompatibleRequestError(errors.join("; "));
  }
}

function getCompatibilityErrors(
  requested: CapabilityFlags,
  profile: ModelProfile
): string[] {
  const req = profile.required ?? {};
  const errors: string[] = [];

  for (const cap of CAP_NAMES) {
    const constraint = req[cap];
    if (constraint === undefined) continue;
    if (constraint && !requested[cap]) {
      errors.push(`${cap} is required but not in request`);
    }
    if (!constraint && requested[cap]) {
      errors.push(`${cap} must not be in request`);
    }
  }

  return errors;
}

export class IncompatibleRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IncompatibleRequestError";
  }
}

/**
 * Given what the request wants and what the model supports natively,
 * return flags for capabilities that must be synthetically provided.
 */
export function resolveNeeded(
  requested: CapabilityFlags,
  native: CapabilityFlags
): CapabilityFlags {
  return {
    search: requested.search && !native.search,
    reasoning: requested.reasoning && !native.reasoning,
    tools: requested.tools && !native.tools,
  };
}
