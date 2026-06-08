import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  classifyUserAgent,
  generateRequestId,
  computeVisitorFingerprint,
  emitSurfaceEvent,
} from "../../../src/lib/surface-events.js";
import type { SurfaceActivationEvent } from "../../../src/lib/surface-events.js";
import { log } from "../../../src/lib/logger.js";

describe("classifyUserAgent", () => {
  it("classifies ClaudeBot as bot", () => {
    const result = classifyUserAgent("ClaudeBot/1.0 (+https://claudebot.ai)");
    expect(result.type).toBe("bot");
    expect(result.matched_pattern).toBe("claudebot");
  });

  it("classifies GPTBot as bot", () => {
    const result = classifyUserAgent("GPTBot/1.0");
    expect(result.type).toBe("bot");
    expect(result.matched_pattern).toBe("gptbot");
  });

  it("classifies Googlebot as bot", () => {
    const result = classifyUserAgent("Googlebot/2.1 (+http://www.google.com/bot.html)");
    expect(result.type).toBe("bot");
    expect(result.matched_pattern).toBe("googlebot");
  });

  it("classifies python-requests as agent", () => {
    const result = classifyUserAgent("python-requests/2.28.0");
    expect(result.type).toBe("agent");
    expect(result.matched_pattern).toBe("python-requests");
  });

  it("classifies curl as agent", () => {
    const result = classifyUserAgent("curl/7.88.1");
    expect(result.type).toBe("agent");
    expect(result.matched_pattern).toBe("curl");
  });

  it("classifies axios as agent", () => {
    const result = classifyUserAgent("axios/1.4.0");
    expect(result.type).toBe("agent");
    expect(result.matched_pattern).toBe("axios");
  });

  it("classifies Chrome browser as browser", () => {
    const result = classifyUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );
    expect(result.type).toBe("browser");
    expect(result.matched_pattern).toBeUndefined();
  });

  it("classifies empty string as unknown", () => {
    const result = classifyUserAgent("");
    expect(result.type).toBe("unknown");
  });

  it("classifies unrecognized UA as unknown", () => {
    const result = classifyUserAgent("my-custom-app/1.0");
    expect(result.type).toBe("unknown");
  });
});

describe("generateRequestId", () => {
  it("returns a valid UUID", () => {
    const id = generateRequestId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("generates unique IDs", () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateRequestId()));
    expect(ids.size).toBe(100);
  });
});

describe("computeVisitorFingerprint", () => {
  it("returns a 12-character hex string", () => {
    const fp = computeVisitorFingerprint("1.2.3.4", "curl/7.88.1");
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
  });

  it("is stable for the same inputs", () => {
    const fp1 = computeVisitorFingerprint("1.2.3.4", "curl/7.88.1");
    const fp2 = computeVisitorFingerprint("1.2.3.4", "curl/7.88.1");
    expect(fp1).toBe(fp2);
  });

  it("differs for different IPs", () => {
    const fp1 = computeVisitorFingerprint("1.2.3.4", "curl/7.88.1");
    const fp2 = computeVisitorFingerprint("5.6.7.8", "curl/7.88.1");
    expect(fp1).not.toBe(fp2);
  });

  it("differs for different UAs", () => {
    const fp1 = computeVisitorFingerprint("1.2.3.4", "curl/7.88.1");
    const fp2 = computeVisitorFingerprint("1.2.3.4", "python-requests/2.28");
    expect(fp1).not.toBe(fp2);
  });
});

describe("emitSurfaceEvent", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("emits structured surface_activation log line via pino", () => {
    const spy = vi.spyOn(log, "info").mockImplementation(() => log as never);
    const event: SurfaceActivationEvent = {
      timestamp: "2026-04-10T00:00:00.000Z",
      event: "surface_activation",
      request_id: "test-uuid",
      surface_id: "llms_txt_and_markdown_docs_surface",
      surface_category: "emerging",
      method: "GET",
      path: "/llms.txt",
      status: 200,
      latency_ms: 3,
      client_ip: "1.2.3.4",
      client_type: "bot",
      client_pattern: "claudebot",
      user_agent: "ClaudeBot/1.0",
      visitor_fingerprint: "8f3a2b1c4d5e",
    };

    emitSurfaceEvent(event);

    expect(spy).toHaveBeenCalledOnce();
    const [payload, msg] = spy.mock.calls[0] as [Record<string, unknown>, string];
    expect(msg).toBe("surface_activation");
    expect(payload.event).toBe("surface_activation");
    expect(payload.surface_id).toBe("llms_txt_and_markdown_docs_surface");
    expect(payload.status).toBe(200);
  });
});
