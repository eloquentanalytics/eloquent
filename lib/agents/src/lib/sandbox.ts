/**
 * QuickJS-in-WASM sandbox executor (SPEC §5).
 *
 * Provides a security-perimeter boundary for agent script execution.
 * The WASM sandbox has zero implicit access to the host process,
 * filesystem, network, or environment variables. Every capability
 * is explicitly injected.
 */

import { MAX_CONSOLE_LOG_ENTRIES, WASM_MEMORY_LIMIT } from "../config.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ConsoleLogEntry {
  ts: string;
  level: string;
  args: unknown[];
}

export interface SandboxResult {
  result: unknown | null;
  error: { message: string; stack?: string } | null;
  consoleLog: ConsoleLogEntry[];
  durationMs: number;
}

export interface SandboxExecutor {
  execute(params: {
    script: string;
    env: Record<string, string>;
    timeoutMs: number;
    definitionId: string;
    fetchBridge: (url: string, init?: RequestInit) => Promise<unknown>;
  }): Promise<SandboxResult>;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

/**
 * Create a sandbox executor backed by @sebastianwessel/quickjs.
 *
 * In test mode, this is replaced with a FakeSandbox that mirrors
 * the same interface. The real implementation wraps the QuickJS WASM
 * engine with console capture, env injection, and timeout handling.
 */
export function createSandboxExecutor(): SandboxExecutor {
  return {
    async execute(params) {
      const startTime = Date.now();
      const consoleLog: ConsoleLogEntry[] = [];
      let truncationWarningAdded = false;

      const pushLog = (level: string, args: unknown[]) => {
        if (consoleLog.length < MAX_CONSOLE_LOG_ENTRIES - 1) {
          consoleLog.push({
            ts: new Date().toISOString(),
            level,
            args,
          });
        } else if (consoleLog.length === MAX_CONSOLE_LOG_ENTRIES - 1 && !truncationWarningAdded) {
          consoleLog.push({
            ts: new Date().toISOString(),
            level: "warn",
            args: [`console output truncated at ${MAX_CONSOLE_LOG_ENTRIES} entries`],
          });
          truncationWarningAdded = true;
        }
        // length >= MAX_CONSOLE_LOG_ENTRIES → drop (the single warning is already recorded)
      };

      try {
        // Dynamic import of variant and loadQuickJs — using the correct
        // @sebastianwessel/quickjs v3 API.
        // We cast the variant to any to bypass the TypeScript namespace vs
        // value mismatch that arises from the ESM default export resolution.
        const [{ loadQuickJs }, variantMod] = await Promise.all([
          import("@sebastianwessel/quickjs"),
          import("@jitl/quickjs-ng-wasmfile-release-sync"),
        ]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const variant = (variantMod as any).default ?? variantMod;

        const { runSandboxed } = await loadQuickJs(variant);

        const result = await runSandboxed(
          async ({ evalCode }) => {
            // Wrap in async IIFE (SPEC §5.3)
            const wrappedScript = `export default await (async () => {\n${params.script}\n})()`;
            return evalCode(wrappedScript);
          },
          {
            executionTimeout: params.timeoutMs,
            memoryLimit: WASM_MEMORY_LIMIT,
            env: params.env as Record<string, unknown>,
            allowFetch: true,
            fetchAdapter: (url: string | URL | Request, init?: RequestInit) =>
              params.fetchBridge(String(url), init) as Promise<Response>,
            console: {
              log: (...args: unknown[]) => pushLog("log", args),
              error: (...args: unknown[]) => pushLog("error", args),
              warn: (...args: unknown[]) => pushLog("warn", args),
              info: (...args: unknown[]) => pushLog("info", args),
              debug: (...args: unknown[]) => pushLog("debug", args),
            },
          },
        );

        const durationMs = Date.now() - startTime;

        if (!result.ok) {
          return {
            result: null,
            error: {
              message: (result as { ok: false; error: { message?: string } }).error?.message ?? String((result as { ok: false; error: unknown }).error),
            },
            consoleLog,
            durationMs,
          };
        }

        return {
          result: (result as { ok: true; data: unknown }).data ?? null,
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
    },
  };
}
