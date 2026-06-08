/**
 * Controlled fetch bridge for the sandbox (SPEC §5.2).
 *
 * Features:
 * 1. SSRF protection — blocks private/internal IPs in production.
 * 2. Per-request timeout — min(10_000, remaining_execution_time).
 * 3. User-Agent injection — EloquentAgent/<definition-id>.
 * 4. Cookie stripping — no cookie forwarding.
 * 5. Simplified response — { status, statusText, headers, body }.
 */

// ---------------------------------------------------------------------------
// SSRF protection (SPEC §5.2 step 1)
// ---------------------------------------------------------------------------

/**
 * Check if a hostname targets a private/internal IP address.
 * In production, these are blocked to prevent SSRF attacks.
 */
export function isPrivateIp(hostname: string): boolean {
  // Loopback
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return true;
  }
  // RFC 1918
  if (/^10\./.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true;
  if (/^192\.168\./.test(hostname)) return true;
  // Link-local
  if (/^169\.254\./.test(hostname)) return true;
  // IPv6 link-local
  if (/^fe80:/i.test(hostname)) return true;
  // Private IPv6
  if (/^fd[0-9a-f]{2}:/i.test(hostname)) return true;
  // 0.0.0.0
  if (hostname === "0.0.0.0") return true;
  return false;
}

// ---------------------------------------------------------------------------
// Fetch bridge factory
// ---------------------------------------------------------------------------

export interface FetchBridgeParams {
  definitionId: string;
  timeoutMs: number;
  nodeEnv: string;
  hostFetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Create a controlled fetch bridge for a sandbox execution.
 *
 * The returned function is injected into the sandbox as the
 * `fetchAdapter` / `fetch` implementation.
 */
export function createFetchBridge(params: FetchBridgeParams): (
  url: string,
  init?: RequestInit,
) => Promise<unknown> {
  const hostFetch = params.hostFetch ?? globalThis.fetch;

  return async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);

    // SSRF protection (SPEC §5.2 step 1)
    if (params.nodeEnv !== "development" && isPrivateIp(parsed.hostname)) {
      throw new Error(
        `SSRF protection: requests to private IP ${parsed.hostname} are blocked`,
      );
    }

    // Per-request timeout (SPEC §5.2 step 2)
    const requestTimeout = Math.min(10_000, params.timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeout);

    try {
      // User-Agent injection (SPEC §5.2 step 3)
      const headers = new Headers(init?.headers);
      headers.set("User-Agent", `EloquentAgent/${params.definitionId}`);
      // No cookie forwarding (SPEC §5.2)
      headers.delete("Cookie");

      const response = await hostFetch(url, {
        ...init,
        headers,
        signal: controller.signal,
      });

      // Simplified response (SPEC §5.2 step 5)
      const body = await response.text();
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((v, k) => {
        responseHeaders[k] = v;
      });

      return {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        body,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
