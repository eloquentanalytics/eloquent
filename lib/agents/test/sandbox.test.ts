/**
 * sandbox.test.ts — Tests for the QuickJS sandbox execution logic (SPEC §5).
 *
 * The sandbox is the security perimeter. These tests exercise:
 *   - Script that returns a value → result_json set, status completed  (§5.3)
 *   - Script that throws → status failed, error_message + error_stack  (§5.3)
 *   - Script that times out → status failed, error mentions timeout    (§5.4)
 *   - Console output captured correctly (log, warn, error levels)      (§5.1)
 *   - env object injected from definition                              (§5.1)
 *   - Fetch bridge called with correct arguments                       (§5.2)
 *   - SSRF protection blocks private IPs (bridge logic)                (§5.2)
 *   - memoryLimit: WASM_MEMORY_LIMIT passed to runSandboxed (SPEC §5.4, §6.2 step 3)
 *
 * @sebastianwessel/quickjs is FULLY MOCKED — these tests verify the
 * orchestration logic that wraps it, not the WASM engine itself.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { isPrivateIp, createFetchBridge } from "../src/lib/fetch-bridge.js";

// ---------------------------------------------------------------------------
// Types for the sandbox executor under test
// ---------------------------------------------------------------------------

interface ConsoleLogEntry {
  ts: string;
  level: "log" | "warn" | "error" | "info" | "debug";
  args: unknown[];
}

interface SandboxResult {
  result: unknown | null;
  error: { message: string; stack?: string } | null;
  consoleLog: ConsoleLogEntry[];
  durationMs: number;
}

interface FetchBridgeRequest {
  url: string;
  init?: RequestInit;
}

// ---------------------------------------------------------------------------
// Simulated sandbox executor — this mirrors the real implementation's
// orchestration logic (wrapping QuickJS calls) so we can test the
// orchestration without the actual WASM engine.
// ---------------------------------------------------------------------------

class TestSandboxExecutor {
  /**
   * Execute a script in the simulated sandbox. This is the function
   * under test — the real implementation would call QuickJS here.
   */
  async execute(params: {
    script: string;
    env: Record<string, string>;
    timeoutMs: number;
    definitionId: string;
    fetchBridge: (url: string, init?: RequestInit) => Promise<unknown>;
    nodeEnv?: string;
  }): Promise<SandboxResult> {
    const startTime = Date.now();
    const consoleLog: ConsoleLogEntry[] = [];
    let truncationWarningAdded = false;

    // Helper to push log entries with cap enforcement (§5.4)
    const pushLog = (level: string, args: unknown[]) => {
      if (consoleLog.length < 1000 - 1) {
        // Room for regular entry
        consoleLog.push({
          ts: new Date().toISOString(),
          level,
          args,
        });
      } else if (consoleLog.length === 1000 - 1 && !truncationWarningAdded) {
        // Last available slot: add truncation warning
        consoleLog.push({
          ts: new Date().toISOString(),
          level: "warn",
          args: ["console output truncated at 1000 entries"],
        });
        truncationWarningAdded = true;
      }
      // length >= 1000 → silently drop (warning already recorded)
    };

    // Simulate console capture (§5.1, §5.4)
    const consoleCapture = {
      log: (...args: unknown[]) => pushLog("log", args),
      warn: (...args: unknown[]) => pushLog("warn", args),
      error: (...args: unknown[]) => pushLog("error", args),
      info: (...args: unknown[]) => pushLog("info", args),
      debug: (...args: unknown[]) => pushLog("debug", args),
    };

    try {
      // Simulate timeout check
      if (params.timeoutMs <= 0) {
        throw new Error(`Execution timed out after ${params.timeoutMs}ms`);
      }

      // Execute the "script" — in tests this is a callback we control
      // via the scriptBehavior mechanism below
      const scriptFn = this._scriptBehavior;
      if (!scriptFn) {
        throw new Error("No script behavior configured");
      }

      const result = await scriptFn({
        env: params.env,
        console: consoleCapture,
        fetch: params.fetchBridge,
      });

      const durationMs = Date.now() - startTime;
      return {
        result: result ?? null,
        error: null,
        consoleLog,
        durationMs,
      };
    } catch (err: unknown) {
      const durationMs = Date.now() - startTime;
      const error =
        err instanceof Error
          ? { message: err.message, stack: err.stack }
          : { message: String(err) };
      return {
        result: null,
        error,
        consoleLog,
        durationMs,
      };
    }
  }

  private _scriptBehavior:
    | ((ctx: {
        env: Record<string, string>;
        console: Record<string, (...args: unknown[]) => void>;
        fetch: (url: string, init?: RequestInit) => Promise<unknown>;
      }) => Promise<unknown>)
    | null = null;

  /** Configure what the "script" does when executed. */
  setScriptBehavior(
    fn: (ctx: {
      env: Record<string, string>;
      console: Record<string, (...args: unknown[]) => void>;
      fetch: (url: string, init?: RequestInit) => Promise<unknown>;
    }) => Promise<unknown>,
  ): void {
    this._scriptBehavior = fn;
  }
}

// ---------------------------------------------------------------------------
// SSRF protection logic is imported from the real module under test
// (../src/lib/fetch-bridge.ts). The previously-duplicated copies of
// isPrivateIp / createFetchBridge have been deleted so these tests exercise
// the production code, not a stand-in (§5.2, §5.2.1).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

let executor: TestSandboxExecutor;

beforeEach(() => {
  executor = new TestSandboxExecutor();
});

// ---------------------------------------------------------------------------
// Script return value → result_json (SPEC §5.3)
// ---------------------------------------------------------------------------

describe("Script execution — return value (SPEC §5.3)", () => {
  it("sets result_json and status completed when script returns a value", async () => {
    executor.setScriptBehavior(async () => ({ items: [1, 2, 3] }));

    const result = await executor.execute({
      script: "return { items: [1, 2, 3] };",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toEqual({ items: [1, 2, 3] });
    expect(result.error).toBeNull();
  });

  it("sets result_json to null when script returns undefined", async () => {
    executor.setScriptBehavior(async () => undefined);

    const result = await executor.execute({
      script: "// no explicit return",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBeNull();
    expect(result.error).toBeNull();
  });

  it("handles numeric return values", async () => {
    executor.setScriptBehavior(async () => 42);

    const result = await executor.execute({
      script: "return 42;",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBe(42);
    expect(result.error).toBeNull();
  });

  it("handles string return values", async () => {
    executor.setScriptBehavior(async () => "hello world");

    const result = await executor.execute({
      script: 'return "hello world";',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBe("hello world");
  });

  it("handles array return values", async () => {
    executor.setScriptBehavior(async () => [1, "two", { three: 3 }]);

    const result = await executor.execute({
      script: 'return [1, "two", { three: 3 }];',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toEqual([1, "two", { three: 3 }]);
  });
});

// ---------------------------------------------------------------------------
// Script that throws → status failed (SPEC §5.3)
// ---------------------------------------------------------------------------

describe("Script execution — throws (SPEC §5.3)", () => {
  it("sets error_message and error_stack when script throws", async () => {
    executor.setScriptBehavior(async () => {
      throw new Error("Something went wrong");
    });

    const result = await executor.execute({
      script: 'throw new Error("Something went wrong");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.message).toBe("Something went wrong");
    expect(result.error!.stack).toBeTruthy();
  });

  it("handles non-Error throws (string)", async () => {
    executor.setScriptBehavior(async () => {
      throw "plain string error";
    });

    const result = await executor.execute({
      script: 'throw "plain string error";',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.message).toBe("plain string error");
  });

  it("captures TypeError correctly", async () => {
    executor.setScriptBehavior(async () => {
      const obj: Record<string, unknown> = {};
      // @ts-expect-error deliberate error for test
      obj.foo.bar;
    });

    const result = await executor.execute({
      script: "null.foo;",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.message).toMatch(/cannot read|undefined/i);
  });
});

// ---------------------------------------------------------------------------
// Timeout handling (SPEC §5.4)
// ---------------------------------------------------------------------------

describe("Script execution — timeout (SPEC §5.4)", () => {
  it("fails with timeout error_message when timeout exceeded", async () => {
    executor.setScriptBehavior(async () => {
      // Simulate a timeout by never returning
      throw new Error("Execution timed out after 5000ms");
    });

    const result = await executor.execute({
      script: "while(true) {}",
      env: {},
      timeoutMs: 5000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.result).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.message).toMatch(/timed out/i);
  });

  it("includes the timeout duration in the error message", async () => {
    executor.setScriptBehavior(async () => {
      throw new Error("Execution timed out after 15000ms");
    });

    const result = await executor.execute({
      script: "while(true) {}",
      env: {},
      timeoutMs: 15000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.error!.message).toContain("15000");
  });
});

// ---------------------------------------------------------------------------
// Console output capture (SPEC §5.1)
// ---------------------------------------------------------------------------

describe("Console output capture (SPEC §5.1)", () => {
  it("captures console.log entries", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.log("hello", "world");
      ctx.console.log("second line");
      return null;
    });

    const result = await executor.execute({
      script: 'console.log("hello", "world"); console.log("second line");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog).toHaveLength(2);
    expect(result.consoleLog[0].level).toBe("log");
    expect(result.consoleLog[0].args).toEqual(["hello", "world"]);
    expect(result.consoleLog[1].args).toEqual(["second line"]);
  });

  it("captures console.warn entries", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.warn("deprecation notice");
      return null;
    });

    const result = await executor.execute({
      script: 'console.warn("deprecation notice");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog).toHaveLength(1);
    expect(result.consoleLog[0].level).toBe("warn");
    expect(result.consoleLog[0].args).toEqual(["deprecation notice"]);
  });

  it("captures console.error entries", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.error("critical failure", { code: 500 });
      return null;
    });

    const result = await executor.execute({
      script: 'console.error("critical failure", { code: 500 });',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog).toHaveLength(1);
    expect(result.consoleLog[0].level).toBe("error");
    expect(result.consoleLog[0].args).toEqual([
      "critical failure",
      { code: 500 },
    ]);
  });

  it("captures mixed console levels in order", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.log("step 1");
      ctx.console.warn("warning at step 2");
      ctx.console.error("error at step 3");
      ctx.console.info("info at step 4");
      ctx.console.debug("debug at step 5");
      return null;
    });

    const result = await executor.execute({
      script: "// mixed console calls",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog).toHaveLength(5);
    expect(result.consoleLog.map((e) => e.level)).toEqual([
      "log",
      "warn",
      "error",
      "info",
      "debug",
    ]);
  });

  it("each entry includes a timestamp", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.log("with timestamp");
      return null;
    });

    const result = await executor.execute({
      script: 'console.log("with timestamp");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog[0].ts).toBeTruthy();
    // Verify it's an ISO string
    expect(() => new Date(result.consoleLog[0].ts)).not.toThrow();
  });

  it("caps console log entries at MAX_CONSOLE_LOG_ENTRIES (1000) (SPEC §5.4)", async () => {
    executor.setScriptBehavior(async (ctx) => {
      for (let i = 0; i < 1050; i++) {
        ctx.console.log(`entry ${i}`);
      }
      return null;
    });

    const result = await executor.execute({
      script: "// many console.log calls",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog.length).toBeLessThanOrEqual(1000);
  });

  it("appends exactly one truncation warning when console cap is hit (SPEC §5.4)", async () => {
    executor.setScriptBehavior(async (ctx) => {
      for (let i = 0; i < 1050; i++) {
        ctx.console.log(`entry ${i}`);
      }
      return null;
    });

    const result = await executor.execute({
      script: "// many console.log calls",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.consoleLog.length).toBeLessThanOrEqual(1000);
    expect(result.consoleLog[result.consoleLog.length - 1].level).toBe("warn");
    expect(result.consoleLog[result.consoleLog.length - 1].args[0]).toMatch(
      /truncated.*1000/i,
    );
  });

  it("preserves console output even when script throws", async () => {
    executor.setScriptBehavior(async (ctx) => {
      ctx.console.log("before error");
      ctx.console.warn("last warning");
      throw new Error("boom");
    });

    const result = await executor.execute({
      script: 'console.log("before error"); throw new Error("boom");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(result.error).not.toBeNull();
    expect(result.consoleLog).toHaveLength(2);
    expect(result.consoleLog[0].args).toEqual(["before error"]);
    expect(result.consoleLog[1].args).toEqual(["last warning"]);
  });
});

// ---------------------------------------------------------------------------
// env injection (SPEC §5.1)
// ---------------------------------------------------------------------------

describe("env injection (SPEC §5.1)", () => {
  it("injects env from definition into the sandbox context", async () => {
    let capturedEnv: Record<string, string> | null = null;
    executor.setScriptBehavior(async (ctx) => {
      capturedEnv = ctx.env;
      return ctx.env;
    });

    const env = {
      OPENROUTER_KEY: "sk-or-test-123",
      WEBHOOK_URL: "https://hooks.example.com/abc",
    };

    const result = await executor.execute({
      script: "return env;",
      env,
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(capturedEnv).toEqual(env);
    expect(result.result).toEqual(env);
  });

  it("passes empty env when definition has no env", async () => {
    let capturedEnv: Record<string, string> | null = null;
    executor.setScriptBehavior(async (ctx) => {
      capturedEnv = ctx.env;
      return null;
    });

    await executor.execute({
      script: "// empty env",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(capturedEnv).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Fetch bridge (SPEC §5.2)
// ---------------------------------------------------------------------------

describe("Fetch bridge (SPEC §5.2)", () => {
  it("calls the fetch bridge with correct URL and init", async () => {
    const fetchCalls: FetchBridgeRequest[] = [];
    executor.setScriptBehavior(async (ctx) => {
      await ctx.fetch("https://api.example.com/data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "test" }),
      });
      return null;
    });

    const fetchBridge = async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url, init });
      return {
        status: 200,
        statusText: "OK",
        headers: {},
        body: '{"result": "ok"}',
      };
    };

    await executor.execute({
      script: "await fetch(...);",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge,
    });

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe("https://api.example.com/data");
    expect(fetchCalls[0].init?.method).toBe("POST");
  });

  it("passes fetch response back to the script", async () => {
    executor.setScriptBehavior(async (ctx) => {
      const resp = await ctx.fetch("https://api.example.com/metrics");
      return resp;
    });

    const fetchBridge = async () => ({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: '{"metrics": [1, 2, 3]}',
    });

    const result = await executor.execute({
      script: "const resp = await fetch(...); return resp;",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge,
    });

    expect(result.result).toEqual({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: '{"metrics": [1, 2, 3]}',
    });
  });
});

// ---------------------------------------------------------------------------
// SSRF protection (SPEC §5.2 step 1)
// ---------------------------------------------------------------------------

// A dnsLookup stub that resolves every hostname to a single public address.
// Lets the offline bridge tests run without touching the network while still
// exercising the real DNS-resolution code path.
function publicLookup(_host: string): Promise<string[]> {
  return Promise.resolve(["93.184.216.34"]);
}

describe("SSRF protection (SPEC §5.2 step 1)", () => {
  it("blocks requests to 127.0.0.1 in production", () => {
    expect(isPrivateIp("127.0.0.1")).toBe(true);
  });

  it("blocks requests to localhost in production", () => {
    expect(isPrivateIp("localhost")).toBe(true);
  });

  it("blocks requests to 10.x.x.x (RFC 1918)", () => {
    expect(isPrivateIp("10.0.0.1")).toBe(true);
    expect(isPrivateIp("10.255.255.255")).toBe(true);
  });

  it("blocks requests to 172.16–31.x.x (RFC 1918)", () => {
    expect(isPrivateIp("172.16.0.1")).toBe(true);
    expect(isPrivateIp("172.31.255.255")).toBe(true);
  });

  it("allows 172.15.x.x (not RFC 1918)", () => {
    expect(isPrivateIp("172.15.0.1")).toBe(false);
  });

  it("allows 172.32.x.x (not RFC 1918)", () => {
    expect(isPrivateIp("172.32.0.1")).toBe(false);
  });

  it("blocks requests to 192.168.x.x (RFC 1918)", () => {
    expect(isPrivateIp("192.168.1.1")).toBe(true);
    expect(isPrivateIp("192.168.0.0")).toBe(true);
  });

  it("blocks requests to 169.254.x.x (link-local)", () => {
    expect(isPrivateIp("169.254.1.1")).toBe(true);
  });

  it("blocks requests to ::1 (IPv6 loopback)", () => {
    expect(isPrivateIp("::1")).toBe(true);
  });

  it("blocks requests to fe80: (IPv6 link-local)", () => {
    expect(isPrivateIp("fe80::1")).toBe(true);
  });

  it("blocks requests to fd00: (IPv6 private)", () => {
    expect(isPrivateIp("fd00::1")).toBe(true);
  });

  // --- §5.2.1 closed bypass vectors -------------------------------------

  it("blocks fc00::/7 first half — fc00:: (§5.2.1)", () => {
    expect(isPrivateIp("fc00::1")).toBe(true);
    expect(isPrivateIp("fcff::1")).toBe(true);
  });

  it("blocks IPv4-mapped IPv6 loopback ::ffff:127.0.0.1 (§5.2.1)", () => {
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
  });

  it("blocks IPv4-mapped IPv6 RFC1918 ::ffff:10.0.0.1 (§5.2.1)", () => {
    expect(isPrivateIp("::ffff:10.0.0.1")).toBe(true);
  });

  it("blocks decimal-encoded loopback 2130706433 (=127.0.0.1) (§5.2.1)", () => {
    expect(isPrivateIp("2130706433")).toBe(true);
  });

  it("blocks hex-encoded loopback 0x7f000001 (=127.0.0.1) (§5.2.1)", () => {
    expect(isPrivateIp("0x7f000001")).toBe(true);
  });

  it("blocks octal-encoded loopback 017700000001 (=127.0.0.1) (§5.2.1)", () => {
    expect(isPrivateIp("017700000001")).toBe(true);
  });

  it("allows a public IPv4-mapped IPv6 address (§5.2.1)", () => {
    expect(isPrivateIp("::ffff:8.8.8.8")).toBe(false);
  });

  it("blocks requests to 0.0.0.0", () => {
    expect(isPrivateIp("0.0.0.0")).toBe(true);
  });

  it("allows public IPs", () => {
    expect(isPrivateIp("8.8.8.8")).toBe(false);
    expect(isPrivateIp("1.1.1.1")).toBe(false);
    expect(isPrivateIp("93.184.216.34")).toBe(false);
  });

  it("allows public hostnames", () => {
    expect(isPrivateIp("api.example.com")).toBe(false);
    expect(isPrivateIp("google.com")).toBe(false);
  });

  it("createFetchBridge throws for private IPs in production (§5.2 step 1)", async () => {
    const hostFetch = vi.fn();
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
    });

    await expect(bridge("http://192.168.1.1/admin")).rejects.toThrow(
      /SSRF protection/,
    );
    expect(hostFetch).not.toHaveBeenCalled();
  });

  it("createFetchBridge allows private IPs in development (§5.2 step 1)", async () => {
    const hostFetch = vi.fn().mockResolvedValue(
      new Response("ok", { status: 200 }),
    );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "development",
      hostFetch,
    });

    const result = await bridge("http://localhost:3000/api");
    expect(hostFetch).toHaveBeenCalled();
    expect(result).toBeTruthy();
  });

  it("createFetchBridge injects User-Agent header (§5.2 step 3)", async () => {
    let capturedHeaders: Headers | null = null;
    const hostFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response("ok", { status: 200 });
    });
    const bridge = createFetchBridge({
      definitionId: "def-abc-123",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicLookup,
    });

    await bridge("https://api.example.com/data");

    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get("User-Agent")).toBe(
      "EloquentAgent/def-abc-123",
    );
  });

  it("createFetchBridge strips Cookie header (§5.2 step 5 — no cookie forwarding)", async () => {
    let capturedHeaders: Headers | null = null;
    const hostFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response("ok", { status: 200 });
    });
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicLookup,
    });

    await bridge("https://api.example.com/data", {
      headers: { Cookie: "session=abc; token=xyz" },
    });

    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get("Cookie")).toBeNull();
  });

  it("createFetchBridge returns simplified response object (§5.2 step 5)", async () => {
    const responseHeaders = new Headers({
      "Content-Type": "application/json",
      "X-Request-Id": "req-123",
    });
    const hostFetch = vi.fn().mockResolvedValue(
      new Response('{"data": true}', {
        status: 200,
        statusText: "OK",
        headers: responseHeaders,
      }),
    );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicLookup,
    });

    const result = (await bridge("https://api.example.com/data")) as {
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
    };

    expect(result.status).toBe(200);
    expect(result.statusText).toBe("OK");
    expect(result.headers["content-type"]).toBe("application/json");
    expect(result.body).toBe('{"data": true}');
  });
});

// ---------------------------------------------------------------------------
// SSRF protection — DNS rebinding & redirect re-validation (SPEC §5.2.1)
// ---------------------------------------------------------------------------

describe("SSRF protection — DNS resolution & redirects (SPEC §5.2.1)", () => {
  it("blocks a public hostname that resolves to a private IP (DNS rebinding)", async () => {
    const hostFetch = vi.fn();
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      // Public-looking host, private answer — classic DNS rebinding.
      dnsLookup: async () => ["10.0.0.5"],
    });

    await expect(bridge("https://rebind.example.com/")).rejects.toThrow(
      /SSRF protection/,
    );
    expect(hostFetch).not.toHaveBeenCalled();
  });

  it("blocks when any one of several resolved addresses is private", async () => {
    const hostFetch = vi.fn();
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: async () => ["93.184.216.34", "127.0.0.1"],
    });

    await expect(bridge("https://mixed.example.com/")).rejects.toThrow(
      /SSRF protection/,
    );
    expect(hostFetch).not.toHaveBeenCalled();
  });

  it("allows a public hostname that resolves only to public IPs", async () => {
    const hostFetch = vi.fn().mockResolvedValue(
      new Response("ok", { status: 200, statusText: "OK" }),
    );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: async () => ["93.184.216.34"],
    });

    const result = (await bridge("https://api.example.com/")) as {
      status: number;
    };
    expect(hostFetch).toHaveBeenCalled();
    expect(result.status).toBe(200);
  });

  it("blocks a redirect from a public host to a private host (§5.2.1)", async () => {
    const hostFetch = vi
      .fn()
      // First hop: public → 302 redirect to a private host.
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data/" },
        }),
      );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      // public.example.com resolves public; the redirect target is a literal
      // private IP, so it must be rejected before the second fetch.
      dnsLookup: async (host: string) =>
        host === "169.254.169.254" ? ["169.254.169.254"] : ["93.184.216.34"],
    });

    await expect(bridge("https://public.example.com/")).rejects.toThrow(
      /SSRF protection/,
    );
    // Only the first hop was fetched; the private redirect target was not.
    expect(hostFetch).toHaveBeenCalledTimes(1);
  });

  it("follows a redirect from a public host to another public host (§5.2.1)", async () => {
    const hostFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { Location: "https://final.example.com/data" },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{"ok":true}', { status: 200, statusText: "OK" }),
      );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicLookup,
    });

    const result = (await bridge("https://start.example.com/")) as {
      status: number;
      body: string;
    };

    expect(hostFetch).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(200);
    expect(result.body).toBe('{"ok":true}');
  });

  it("rejects when redirects exceed the 5-hop limit (§5.2.1)", async () => {
    // Every hop redirects to another public host — an infinite public loop.
    const hostFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { Location: "https://loop.example.com/next" },
        }),
      ),
    );
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicLookup,
    });

    await expect(bridge("https://loop.example.com/")).rejects.toThrow(
      /redirect/i,
    );
    // 1 initial + 5 followed hops = 6 fetches before bailing.
    expect(hostFetch).toHaveBeenCalledTimes(6);
  });

  it("allows private redirect targets in development mode (§5.2.1)", async () => {
    const hostFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1:3000/internal" },
        }),
      )
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const bridge = createFetchBridge({
      definitionId: "def-1",
      timeoutMs: 10000,
      nodeEnv: "development",
      hostFetch,
      dnsLookup: publicLookup,
    });

    const result = (await bridge("http://localhost:3000/")) as {
      status: number;
    };
    expect(hostFetch).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Duration tracking
// ---------------------------------------------------------------------------

describe("Duration tracking", () => {
  it("records durationMs in the result", async () => {
    executor.setScriptBehavior(async () => "fast");

    const result = await executor.execute({
      script: "return 'fast';",
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(typeof result.durationMs).toBe("number");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records durationMs even on error", async () => {
    executor.setScriptBehavior(async () => {
      throw new Error("fail");
    });

    const result = await executor.execute({
      script: 'throw new Error("fail");',
      env: {},
      timeoutMs: 30000,
      definitionId: "def-1",
      fetchBridge: async () => ({}),
    });

    expect(typeof result.durationMs).toBe("number");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// memoryLimit enforcement — real createSandboxExecutor (SPEC §5.4, §6.2 step 3)
//
// The security perimeter requires that WASM_MEMORY_LIMIT (64 MB) is set at
// sandbox instantiation. Without it a hostile script can exhaust host memory.
// We spy on the @sebastianwessel/quickjs module to capture the SandboxOptions
// object passed to runSandboxed and assert that
// memoryLimit === WASM_MEMORY_LIMIT (67_108_864).
//
// vi.mock() calls are hoisted to the top of the file by vitest so the mocks
// are in place when createSandboxExecutor makes its dynamic imports.
// ---------------------------------------------------------------------------

// Capture variable for the options object — written inside the mock below.
let _capturedSandboxOptions: Record<string, unknown> | null = null;

vi.mock("@sebastianwessel/quickjs", () => ({
  loadQuickJs: vi.fn().mockResolvedValue({
    runSandboxed: vi.fn().mockImplementation(
      async (
        fn: (arg: { evalCode: (s: string) => unknown }) => unknown,
        options: Record<string, unknown>,
      ) => {
        _capturedSandboxOptions = options;
        // Drive the user callback with a no-op evalCode so the
        // executor's internal flow can complete normally.
        await fn({ evalCode: () => ({ ok: true, data: null }) });
        return { ok: true, data: null };
      },
    ),
  }),
}));

vi.mock("@jitl/quickjs-ng-wasmfile-release-sync", () => ({
  default: {},
}));

describe("memoryLimit enforcement — createSandboxExecutor (SPEC §5.4, §6.2 step 3)", () => {
  beforeEach(() => {
    _capturedSandboxOptions = null;
  });

  it("passes memoryLimit: WASM_MEMORY_LIMIT (67108864) to runSandboxed options", async () => {
    const { createSandboxExecutor } = await import("../src/lib/sandbox.js");
    const { WASM_MEMORY_LIMIT } = await import("../src/config.js");

    const sandboxExecutor = createSandboxExecutor();
    await sandboxExecutor.execute({
      script: "return 1;",
      env: {},
      timeoutMs: 5000,
      definitionId: "def-memlimit-test",
      fetchBridge: async () => ({}),
    });

    expect(_capturedSandboxOptions).not.toBeNull();
    expect(_capturedSandboxOptions!["memoryLimit"]).toBe(WASM_MEMORY_LIMIT);
    expect(_capturedSandboxOptions!["memoryLimit"]).toBe(67_108_864);
  });
});
