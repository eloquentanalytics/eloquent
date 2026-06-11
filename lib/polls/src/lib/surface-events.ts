import { createHash, randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { getAuth } from "eloquentsurfaces/auth";
import type { SurfaceMetadata } from "../surfaces/registry.js";
import { getClientIp } from "../middleware/rate-limit.js";
import { log } from "./logger.js";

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
}

// Specific patterns first — generic "bot"/"crawler"/"spider" last to avoid masking them
const BOT_PATTERNS = [
  "claudebot",
  "claude-user",
  "gptbot",
  "perplexitybot",
  "anthropic",
  "headlesschrome",
  "googlebot",
  "bingbot",
  "yandexbot",
  "baiduspider",
  "slurp",
  "duckduckbot",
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

export function classifyUserAgent(ua: string): ClientClassification {
  if (!ua) return { type: "unknown" };

  const lower = ua.toLowerCase();

  for (const pattern of BOT_PATTERNS) {
    if (lower.includes(pattern)) {
      return { type: "bot", matched_pattern: pattern };
    }
  }

  for (const pattern of AGENT_PATTERNS) {
    if (lower.includes(pattern)) {
      return { type: "agent", matched_pattern: pattern };
    }
  }

  // Browsers typically include "Mozilla" in their UA string
  if (lower.includes("mozilla") || lower.includes("chrome") || lower.includes("safari") || lower.includes("firefox")) {
    return { type: "browser" };
  }

  return { type: "unknown" };
}

export function generateRequestId(): string {
  return randomUUID();
}

export function computeVisitorFingerprint(ip: string, ua: string): string {
  return createHash("sha256").update(`${ip}|${ua}`).digest("hex").slice(0, 12);
}

export function emitSurfaceEvent(event: SurfaceActivationEvent): void {
  log.info({ ...event }, "surface_activation");
}

export function createSurfaceActivationMiddleware(meta: SurfaceMetadata): MiddlewareHandler {
  return async (c, next) => {
    const start = Date.now();
    const requestId = c.get("requestId") || generateRequestId();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);

    await next();

    const ua = c.req.header("user-agent") || "";
    const classified = classifyUserAgent(ua);
    const ip = getClientIp(c);

    emitSurfaceEvent({
      timestamp: new Date().toISOString(),
      event: "surface_activation",
      request_id: requestId,
      surface_id: meta.pattern_id,
      surface_category: meta.category,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      latency_ms: Date.now() - start,
      client_ip: ip,
      client_type: classified.type,
      client_pattern: classified.matched_pattern,
      user_agent: ua,
      user_id: getAuth(c)?.specialistId ?? undefined,
      visitor_fingerprint: computeVisitorFingerprint(ip, ua),
    });
  };
}
