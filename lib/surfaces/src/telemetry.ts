/**
 * Activation telemetry: client classification, fingerprinting, request ids, the
 * pluggable sink, and the event builder. All framework-free.
 */

import { createHash, randomUUID } from "node:crypto";
import type { Logger } from "./logger.js";
import type {
  ClientClassification,
  RequestContext,
  SurfaceActivationEvent,
  SurfaceMetadata,
  TelemetrySink,
} from "./types.js";

// Specific patterns first — generic "bot"/"crawler"/"spider" last to avoid masking them.
const BOT_PATTERNS = [
  "claudebot",
  "claude-user",
  "gptbot",
  "oai-searchbot",
  "perplexitybot",
  "anthropic",
  "headlesschrome",
  "googlebot",
  "google-extended",
  "bingbot",
  "yandexbot",
  "baiduspider",
  "slurp",
  "duckduckbot",
  "ccbot",
  "facebookexternalhit",
  "twitterbot",
  "linkedinbot",
  "bot",
  "crawler",
  "spider",
];

const AGENT_PATTERNS = [
  "python-requests",
  "python-httpx",
  "curl",
  "node-fetch",
  "axios",
  "go-http-client",
  "httpie",
  "wget",
  "okhttp",
  "ruby",
  "java",
  "libcurl",
  "postman",
  "insomnia",
];

/** Host-extensible pattern lists (see telemetry_spec_details). */
export function addClientPatterns(opts: { bots?: string[]; agents?: string[] }): void {
  if (opts.bots) BOT_PATTERNS.unshift(...opts.bots.map((p) => p.toLowerCase()));
  if (opts.agents) AGENT_PATTERNS.unshift(...opts.agents.map((p) => p.toLowerCase()));
}

export function classifyUserAgent(ua: string): ClientClassification {
  if (!ua) return { type: "unknown" };

  const lower = ua.toLowerCase();

  for (const pattern of BOT_PATTERNS) {
    if (lower.includes(pattern)) return { type: "bot", matched_pattern: pattern };
  }
  for (const pattern of AGENT_PATTERNS) {
    if (lower.includes(pattern)) return { type: "agent", matched_pattern: pattern };
  }
  if (
    lower.includes("mozilla") ||
    lower.includes("chrome") ||
    lower.includes("safari") ||
    lower.includes("firefox")
  ) {
    return { type: "browser" };
  }
  return { type: "unknown" };
}

export function generateRequestId(): string {
  return randomUUID();
}

/** Salt-free SHA256 of `ip|ua` truncated to 12 chars. */
export function computeVisitorFingerprint(ip: string, ua: string): string {
  return createHash("sha256").update(`${ip}|${ua}`).digest("hex").slice(0, 12);
}

let boundLogger: Logger | undefined;

/**
 * Bind a pino logger so the defaultSink emits surface_activation events
 * through it instead of bare console.log. Call once at service startup.
 * If no logger is bound, defaultSink falls back to JSON-on-stdout.
 */
export function setDefaultSinkLogger(logger: Logger | undefined): void {
  boundLogger = logger;
}

/** Default sink: JSON-to-stdout (unchanged behavior from the reference). */
export const defaultSink: TelemetrySink = (event) => {
  if (boundLogger) {
    boundLogger.info({ surface_activation: event }, "surface_activation");
    return;
  }
  console.log(JSON.stringify(event));
};

function deriveOutcome(status: number): SurfaceActivationEvent["outcome"] {
  if (status >= 500) return "error";
  if (status >= 400) return "rejected";
  return "ok";
}

/**
 * Build a `surface_activation` event from the request context. Reads back the
 * tool name and outcome stamped into request scope (by dispatch and
 * commonErrorHandler respectively); falls back to deriving outcome from status.
 */
export function buildActivationEvent(opts: {
  meta: SurfaceMetadata;
  role: "terminal" | "passthrough";
  ctx: RequestContext;
  startedAt: number;
  siteId?: string;
}): SurfaceActivationEvent {
  const { meta, role, ctx, startedAt, siteId } = opts;
  const ua = ctx.header("user-agent") || "";
  const classified = classifyUserAgent(ua);
  const ip = ctx.clientIp;
  const status = ctx.res.status;
  const tool = ctx.get<string>("tool");
  // access_pattern is read back exactly the way `tool` is — from a request-scoped
  // marker a surface stamps (ctx.set("access_pattern", …)) — falling back to the
  // request signal an affordance carries: a `?via=…` query param, then an
  // `X-Eloquent-Access-Pattern` header. The catalog's unit of measurement, 1:1
  // with surfaces.access_pattern.tag (SPEC.md catalog_schema; spec/probe.md §6).
  const accessPattern =
    ctx.get<string>("access_pattern") ||
    ctx.query("via") ||
    ctx.header("x-eloquent-access-pattern") ||
    undefined;
  const outcome = ctx.get<SurfaceActivationEvent["outcome"]>("outcome") ?? deriveOutcome(status);

  return {
    timestamp: new Date().toISOString(),
    event: "surface_activation",
    request_id: ctx.get<string>("requestId") || generateRequestId(),
    surface_id: meta.pattern_id,
    surface_category: meta.category,
    method: ctx.method,
    path: ctx.path,
    status,
    latency_ms: Date.now() - startedAt,
    client_ip: ip,
    client_type: classified.type,
    client_pattern: classified.matched_pattern,
    user_agent: ua,
    user_id: ctx.principal.id,
    visitor_fingerprint: computeVisitorFingerprint(ip, ua),
    tool: tool || undefined,
    access_pattern: accessPattern || undefined,
    surface_role: role,
    outcome,
    site_id: siteId,
  };
}
