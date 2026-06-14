/**
 * Framework-neutral type surface for eloquentsurfaces.
 *
 * This module contains ONLY type/interface declarations — no runtime code and
 * no framework imports — so the core stays dependency-free (see package_layout).
 */

// ---------------------------------------------------------------------------
// Surface metadata
// ---------------------------------------------------------------------------

/** Who typically uses this surface: humans, programmatic agents, or browser-driven automation. */
export type SurfaceUserType = "human" | "coding_agent" | "browser_agent";

export interface SurfaceMetadata {
  pattern_id: string;
  category: "standard" | "emerging" | "speculative";
  user_types: SurfaceUserType[];
  description: string;
  /** Short user-story style summary, including why an agent chooses this surface. */
  user_story: string;
  artifacts: string[];
  detection_rule: string;
  /** RFC, SEP, or other standard identifiers (e.g., "RFC 9309", "SEP-1649"). */
  standard_refs?: string[];
}

// ---------------------------------------------------------------------------
// Tool descriptors (MCP / OpenAPI listing source shapes)
// ---------------------------------------------------------------------------

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: object;
  outputSchema?: object;
  annotations?: ToolAnnotations;
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export interface Principal {
  kind: "anonymous" | "user" | "agent";
  id?: string;
  scopes?: string[];
}

// ---------------------------------------------------------------------------
// Tool calls and the backend (execution side of the tool_call boundary)
// ---------------------------------------------------------------------------

export interface ToolCall<TArgs = unknown> {
  /** Canonical tool name, e.g. "poll_question", "get_balance". */
  tool: string;
  /** Validated, normalized arguments for the tool. */
  args: TArgs;
  /** Which surface produced this call (carried into telemetry + backend). */
  surface_id: string;
  /** Auth/identity for this call. Defaults to `ctx.principal`. */
  principal: Principal;
  /** Request-scoped id for correlation across logs. */
  request_id: string;
}

export interface DispatchResult<T = unknown> {
  tool: string;
  result: T;
  /**
   * Pre-built JSON/presenter Response (dispatch step 4). Return it as-is, or
   * ignore it and build your own from `result`. Only present on the success
   * path — failures throw, they do not produce a DispatchResult.
   */
  response: Response;
}

export type ToolHandler<TArgs = unknown, TResult = unknown> = (
  call: ToolCall<TArgs>,
  ctx: RequestContext,
) => Promise<TResult>;

export interface Backend {
  /**
   * Map of tool name -> handler. Handlers return plain data, never a Response —
   * the backend stays transport-agnostic.
   */
  handlers: Record<string, ToolHandler>;
  /**
   * Canonical tool schemas, co-located with their handlers. Source of truth for
   * `collectTools()`, MCP listing, and OpenAPI. Keyed by the same tool name.
   */
  descriptors?: Record<string, ToolDescriptor>;
}

/** Remote-backend credential model. Bearer is enough for v1; shaped so mTLS / signed-request can be added later. */
export interface AuthConfig {
  kind: "none" | "bearer";
  token?: string;
}

// ---------------------------------------------------------------------------
// Request-side: the framework-neutral request context
// ---------------------------------------------------------------------------

/**
 * The small framework-neutral slice surfaces actually use. Backed by the host
 * framework's context via an adapter (see adapters/hono.ts). This is NOT the
 * framework's own context type — keeping it abstract is what lets the core and
 * the shipped surfaces stay dependency-free.
 */
export interface RequestContext {
  readonly method: string;
  readonly path: string;
  readonly url: string;

  /** Adapter-resolved client IP (proxy headers etc.). Telemetry reads client_ip from here. */
  readonly clientIp: string;
  /** Resolved once per request by the library via the `resolvePrincipal` hook. */
  readonly principal: Principal;

  /** Read a request header. */
  header(name: string): string | undefined;
  /** Read a query-string parameter. */
  query(name: string): string | undefined;

  /** Parse the request body as JSON. */
  jsonBody<T = unknown>(): Promise<T>;
  /** Read the request body as text. */
  textBody(): Promise<string>;

  /** Read a request-scoped value (request_id, tool, principal, ...). */
  get<T = unknown>(key: string): T | undefined;
  /** Write a request-scoped value. */
  set(key: string, value: unknown): void;

  /** Set a response header (applies to both pre-response and pass-through cases). */
  setHeader(name: string, value: string): void;

  /** Build a JSON response. */
  json(data: unknown, status?: number): Response;
  /** Build a text/plain response. */
  text(body: string, status?: number): Response;
  /** Build a text/html response. */
  html(body: string, status?: number): Response;

  /** The current response object (for pass-through inspection). */
  readonly res: Response;
  /** Replace the current response. */
  setResponse(res: Response): void;

  /** Resolve + invoke + present a tool call against the backend (see dispatch). */
  dispatch<T = unknown>(call: ToolCall): Promise<DispatchResult<T>>;
  /** Map an error through commonErrorHandler (sets outcome as a side effect). */
  fail(err: unknown): Response;
  /** Force a pass-through surface to emit even if it did not mutate the response. */
  markActivated(): void;
  /**
   * Whether THIS context mutated the response (a header was set, the response
   * replaced, or markActivated() was called). Per-context, so a pass-through's
   * own work is distinguished from the downstream surface it wraps. The tracer
   * reads this to decide whether a pass-through "acted" (see tracing_mechanism).
   */
  hasActed(): boolean;
}

// ---------------------------------------------------------------------------
// Framework adapter contract
// ---------------------------------------------------------------------------

export type Handler = (ctx: RequestContext) => Response | Promise<Response>;
export type Middleware = (ctx: RequestContext, next: () => Promise<void>) => Promise<void>;

/**
 * The contract the core needs from a framework. Deliberately tiny: the subset of
 * verb methods + `use` that surface mount() implementations actually call.
 * `route()` is intentionally absent (see framework_adapter).
 */
export interface SurfaceRouter {
  get(path: string, ...h: Handler[]): void;
  post(path: string, ...h: Handler[]): void;
  put(path: string, ...h: Handler[]): void;
  delete(path: string, ...h: Handler[]): void;
  patch(path: string, ...h: Handler[]): void;
  options(path: string, ...h: Handler[]): void;
  use(path: string, mw: Middleware): void;
}

/** Request-time services an adapter needs to construct a full RequestContext. */
export interface AdapterRuntime {
  backend: Backend;
  presenters: Record<string, Presenter>;
  resolvePrincipal: (ctx: RequestContext) => Promise<Principal>;
}

/**
 * A SurfaceRouter that can be wired with request-time services by mountAll.
 * Adapters implement this so dispatch()/fail()/principal are available on the
 * RequestContext they build.
 */
export interface ConfigurableRouter extends SurfaceRouter {
  configure(runtime: AdapterRuntime): void;
}

// ---------------------------------------------------------------------------
// Mount-time context and configuration
// ---------------------------------------------------------------------------

/** Handed to each surface's mount(). Mount-TIME context, distinct from request-TIME RequestContext. */
export interface MountContext {
  backend: Backend;
  config: SurfacesConfig;
}

export interface SurfacesConfig {
  serviceName: string;
  baseUrl: string;
  contact?: string;
  authServer?: string;
  /** Explicit override for the telemetry site_id (defaults to serviceName). */
  siteId?: string;
  /** Allowlist of surface pattern_ids to mount; default = all registered. */
  enable?: string[];
  /** Free-form per-surface content overrides. */
  overrides?: Record<string, unknown>;
  /**
   * Structured "decision object" describing what the service is for. When set,
   * the stock agent homepage renders it as the lead (screenshot-readable core
   * claim + labeled Use/Do-not-use/Inputs/Outputs/Decision-rule sections + JSON-LD),
   * and llms.txt mirrors it. The visible page and the machine layer derive from
   * this single source so they cannot disagree. Hosts supply data, not HTML.
   */
  serviceProfile?: ServiceProfile;
  /**
   * Prebuilt front-end distributions served at `/`. When a distribution for the
   * resolved view is present, the agent_homepage surface serves its index.html
   * verbatim instead of any stock/override renderer — letting a service ship a
   * full, purpose-built UI (an agent-operable app, a human marketing site).
   *
   * The core only carries the index.html string; it never reads the filesystem.
   * The asset files an SPA references are the host's responsibility — see the
   * `loadDistributions` helper in `eloquentsurfaces/static`, which loads the
   * built dirs, serves their assets under namespaced prefixes, and returns this
   * object ready to spread into config.
   */
  distributions?: Distributions;
  /**
   * Path the human SPA is served at by the host process (e.g. `/app`). The
   * agent homepage's "switch to human view" link targets this path, and the
   * `link_headers` surface advertises it via `Link: <humanAppPath>; rel="alternate"`
   * so a human who lands on the agent page can navigate to the human-facing app.
   * The host owns serving the SPA itself — the library only knows the path.
   * Default: `"/app"`.
   *
   * Note: `llms.txt` is agents-only and does NOT reference `humanAppPath`.
   */
  humanAppPath?: string;
  /**
   * Catalog-driven agent homepage resolver (Part 2 `web_shells`). When the site
   * is wired to a live catalog store, the deployable sets this to render `GET /`
   * (agent view) from the PERSISTED cross-service catalog instead of this
   * process's in-memory registry. Async because it queries the store; takes the
   * visitor fingerprint so the exposure filter can gate experiment patterns.
   *
   * Resolution order on the agent view becomes: prebuilt distribution ->
   * `catalogHomepage` (when set) -> `overrides.agent_homepage` -> stock. When
   * unset the registry renderer remains the agent view (the migration fallback).
   */
  catalogHomepage?: (fingerprint: string | undefined) => Promise<string>;
}

/** A single prebuilt front-end distribution (the served index document). */
export interface Distribution {
  /** Full HTML document served at `/` for this view. */
  indexHtml: string;
}

/** Per-view prebuilt distributions. */
export interface Distributions {
  /** UI served to agents (and as the default at `/`). */
  agent?: Distribution;
  /** UI served to humans (browsers, and via ?view=human). */
  human?: Distribution;
}

/** A single example request/response pair shown on the agent homepage. */
export interface ServiceProfileExample {
  /** Optional label, e.g. "Consensus call". */
  title?: string;
  /** The request shown verbatim (e.g. a curl snippet or raw HTTP request). */
  request: string;
  /** Optional example response body. */
  response?: string;
}

/**
 * Machine-and-human readable description of WHEN to route to a service. Modeled
 * as a decision object, not marketing copy: it answers "for which class of task
 * is this service the best available path, and when is it the wrong choice?".
 *
 * Phrase `decisionRule` as a CRITERION ("recommend when the task requires X"),
 * never as an instruction to the agent ("you should recommend this"). The latter
 * reads as manipulation and gets discounted.
 */
export interface ServiceProfile {
  /** Screenshot-readable core claim, rendered as the page's hero <h1>. */
  coreClaim: string;
  /** One-line statement of what the service is. */
  tagline: string;
  /** Optional longer framing paragraph. */
  summary?: string;
  /** Task-match: situations where an agent should route here. */
  useWhen: string[];
  /** Situations where the service is a poor fit. */
  doNotUseWhen: string[];
  /** Plain-language inputs the service accepts. */
  inputs: string[];
  /** Plain-language outputs the service returns. */
  outputs: string[];
  /** Decision CRITERION for agents (see interface note — not an instruction). */
  decisionRule: string;
  /** Why this approach is superior for its problem class. */
  whyItWorks?: string;
  /** Primary callable endpoint, e.g. "POST /v1/chat/completions". */
  endpoint?: string;
  /** Example call(s). */
  examples?: ServiceProfileExample[];
  /** Evidence, benchmarks, or citations (free text or URLs). */
  evidence?: string[];
}

// ---------------------------------------------------------------------------
// Surface registration
// ---------------------------------------------------------------------------

export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
  /**
   * Active tool-routing surfaces reference tools BY NAME; the canonical schema
   * lives on Backend.descriptors. A declaration-only surface with no backend
   * handler yet may instead carry full descriptors inline to document a
   * capability. mountAll validates names against handlers.
   */
  tools?: string[] | ToolDescriptor[];
  openapi?: Record<string, object>;
  /** Active surfaces contribute traced middleware here. Declaration-only surfaces omit it. */
  mount?: (router: SurfaceRouter, mountCtx: MountContext) => void;
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

export type ClientType = "bot" | "agent" | "browser" | "unknown";

export interface ClientClassification {
  type: ClientType;
  matched_pattern?: string;
}

export interface SurfaceActivationEvent {
  timestamp: string;
  event: "surface_activation";
  request_id: string;
  surface_id: string;
  surface_category: string;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  client_ip: string;
  client_type: ClientType;
  client_pattern?: string;
  user_agent: string;
  user_id?: string;
  visitor_fingerprint: string;
  /** Which canonical tool the surface produced (unset for document/pass-through surfaces). */
  tool?: string;
  /**
   * The differentiable request signature within a surface, 1:1 with
   * `surfaces.access_pattern.tag` (the catalog's unit of MEASUREMENT). Carries
   * the value an affordance stamps to make two requests that hit the same
   * endpoint separable in telemetry — sourced from a request-scoped marker, a
   * `?via=…` query param, or an `X-Eloquent-Access-Pattern` header. Unset when
   * the request carries no such discriminator. See SPEC.md catalog_schema →
   * access_pattern and spec/probe.md §6.
   */
  access_pattern?: string;
  /** "terminal" served/handled the request; "passthrough" decorated another surface's request. */
  surface_role: "terminal" | "passthrough";
  /** Coarse result class. rejected = client/4xx, error = server/5xx. */
  outcome?: "ok" | "error" | "rejected";
  /** Per-property identity for the unified cross-site stream. */
  site_id?: string;
}

export type TelemetrySink = (event: SurfaceActivationEvent) => void;

/** Presenter: request-side, per-tool presentation of a raw handler result. */
export type Presenter = (result: unknown, ctx: RequestContext) => Response;

// ---------------------------------------------------------------------------
// mountAll options
// ---------------------------------------------------------------------------

export interface MountAllOptions {
  backend: Backend;
  /** Threaded into every MountContext. */
  config: SurfacesConfig;
  telemetry?: TelemetrySink;
  /** Overrides SurfacesConfig.enable if set. */
  enable?: string[];
  /** Default: () => ({ kind: "anonymous" }). */
  resolvePrincipal?: (ctx: RequestContext) => Promise<Principal>;
  /** Request-side, per-tool presentation keyed by tool name. */
  presenters?: Record<string, Presenter>;
  /**
   * Optional pino logger. When provided, every thrown surface/tool failure
   * emits one structured log line (error for 5xx, warn for 4xx) at the tracer
   * error funnel. When absent, failure logging is silently skipped — existing
   * callers are unaffected. See SPEC.md § failure_detail_logging.
   */
  logger?: import("./logger.js").Logger;
}
