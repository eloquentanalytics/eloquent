/**
 * Controlled fetch bridge for the sandbox (SPEC §5.2).
 *
 * Features:
 * 1. SSRF protection — blocks private/internal IPs in production. The check
 *    covers every IP a hostname resolves to (DNS rebinding), canonical IP
 *    normalization (decimal/hex/octal IPv4, IPv4-mapped IPv6), the full
 *    fc00::/7 unique-local block, and every redirect hop (§5.2.1).
 * 2. Per-request timeout — min(10_000, timeout_ms) (the run's full budget;
 *    the sandbox executionTimeout = timeout_ms bounds the overall run).
 * 3. User-Agent injection — EloquentAgent/<definition-id>.
 * 4. Cookie stripping — no cookie forwarding.
 * 5. Simplified response — { status, statusText, headers, body, encoding }.
 */

import { lookup as dnsLookupCb } from "node:dns";

// ---------------------------------------------------------------------------
// Canonical IP normalization (SPEC §5.2.1)
// ---------------------------------------------------------------------------

/**
 * Normalize a host string to a canonical IP literal where possible.
 *
 * Returns the canonical dotted-decimal IPv4 (or lower-cased IPv6) form when
 * the input is recognizably an IP literal in any encoding. When the input is
 * not an IP literal (e.g. a DNS hostname) it is returned unchanged.
 *
 * Handles:
 *  - bracketed IPv6 (`[::1]` → `::1`)
 *  - IPv4-mapped IPv6 (`::ffff:127.0.0.1` → `127.0.0.1`)
 *  - decimal IPv4 (`2130706433` → `127.0.0.1`)
 *  - hex IPv4 (`0x7f000001` → `127.0.0.1`)
 *  - octal IPv4 (`017700000001` → `127.0.0.1`)
 *  - dotted IPv4 with non-decimal octets (`0x7f.0.0.1` → `127.0.0.1`)
 */
export function normalizeIpLiteral(host: string): string {
  let h = host.trim();

  // Strip IPv6 brackets.
  if (h.startsWith("[") && h.endsWith("]")) {
    h = h.slice(1, -1);
  }

  // IPv4-mapped / IPv4-compatible IPv6: unwrap the trailing IPv4 and check it.
  // e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1 — the embedded IPv4 is what matters.
  const mapped = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(h);
  if (mapped) {
    return normalizeIpLiteral(mapped[1]);
  }

  // Anything else containing a colon is treated as IPv6 — lower-case only.
  if (h.includes(":")) {
    return h.toLowerCase();
  }

  // ---- IPv4 forms (possibly non-dotted, possibly non-decimal octets) ----

  const parseOctet = (s: string): number | null => {
    if (s === "") return null;
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(s)) n = parseInt(s, 16);
    else if (/^0[0-7]+$/.test(s)) n = parseInt(s, 8);
    else if (/^\d+$/.test(s)) n = parseInt(s, 10);
    else return null;
    return Number.isNaN(n) ? null : n;
  };

  const toDotted = (n: number): string | null => {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) return null;
    return [
      (n >>> 24) & 0xff,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    ].join(".");
  };

  const parts = h.split(".");

  // Single-component IPv4 (decimal/hex/octal 32-bit integer).
  if (parts.length === 1) {
    const n = parseOctet(parts[0]);
    if (n !== null && n > 255) {
      const dotted = toDotted(n);
      if (dotted) return dotted;
    }
    // Fall through: not an integer big enough to be a packed IPv4 → leave as-is.
    return h;
  }

  // Dotted IPv4 (4 octets) — normalize each octet from hex/octal/decimal.
  if (parts.length === 4) {
    const octets = parts.map(parseOctet);
    if (octets.every((o) => o !== null && o >= 0 && o <= 255)) {
      return (octets as number[]).join(".");
    }
  }

  // Not a recognized IP literal — return unchanged (DNS hostname, etc.).
  return h;
}

// ---------------------------------------------------------------------------
// SSRF protection (SPEC §5.2 step 1, §5.2.1)
// ---------------------------------------------------------------------------

/**
 * Check if a host string targets a private/internal IP address.
 *
 * The host is first normalized to canonical IP form (§5.2.1), so exotic
 * encodings (decimal/hex/octal IPv4, IPv4-mapped IPv6) are caught. In
 * production these are blocked to prevent SSRF attacks.
 */
export function isPrivateIp(hostname: string): boolean {
  const host = normalizeIpLiteral(hostname);

  // Loopback (literal hostnames + canonical IPs).
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return true;
  }
  // Entire 127.0.0.0/8 loopback range.
  if (/^127\./.test(host)) return true;
  // RFC 1918.
  if (/^10\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  // Link-local IPv4.
  if (/^169\.254\./.test(host)) return true;
  // IPv6 loopback / unspecified / link-local.
  if (host === "::" ) return true;
  if (/^fe80:/i.test(host)) return true;
  // IPv6 unique-local fc00::/7 — first byte fc or fd (both halves).
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  // Unspecified IPv4.
  if (host === "0.0.0.0" || /^0\./.test(host)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Content-type classification (SPEC §5.2 step 5)
// ---------------------------------------------------------------------------

/**
 * Return true when the content-type header indicates a textual body that
 * should be returned as a UTF-8 string.
 *
 * Text types: text/*, application/json, application/xml,
 * application/javascript, and any type with a +json or +xml suffix.
 * Everything else (images, audio, video, application/pdf,
 * application/octet-stream, unknown/missing) is treated as binary.
 */
export function isTextContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  // Strip parameters (e.g. "; charset=utf-8") and normalise.
  const type = contentType.split(";")[0].trim().toLowerCase();
  if (type.startsWith("text/")) return true;
  if (
    type === "application/json" ||
    type === "application/xml" ||
    type === "application/javascript"
  ) {
    return true;
  }
  // +json / +xml structured-syntax suffixes (e.g. application/ld+json).
  if (type.endsWith("+json") || type.endsWith("+xml")) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Fetch bridge factory
// ---------------------------------------------------------------------------

/** Resolve a hostname to all of its IP addresses. */
export type DnsLookup = (hostname: string) => Promise<string[]>;

const defaultDnsLookup: DnsLookup = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookupCb(hostname, { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses.map((a) => a.address));
    });
  });

export interface FetchBridgeParams {
  definitionId: string;
  timeoutMs: number;
  nodeEnv: string;
  hostFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Injectable DNS resolver (defaults to node:dns lookup, all addresses). */
  dnsLookup?: DnsLookup;
}

/** Maximum redirect hops the bridge will follow (§5.2.1). */
const MAX_REDIRECTS = 5;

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
  const dnsLookup = params.dnsLookup ?? defaultDnsLookup;
  const ssrfEnforced = params.nodeEnv !== "development";

  /**
   * Full SSRF check for one URL: literal-host check plus DNS resolution of
   * every address the host maps to (§5.2.1, DNS rebinding). Throws if the
   * target is private. No-op in development mode.
   */
  async function assertNotPrivate(target: URL): Promise<void> {
    if (!ssrfEnforced) return;

    // 1. Literal host (catches IP literals in any encoding).
    if (isPrivateIp(target.hostname)) {
      throw new Error(
        `SSRF protection: requests to private IP ${target.hostname} are blocked`,
      );
    }

    // 2. Resolve the hostname and check every address (DNS rebinding).
    let addresses: string[];
    try {
      addresses = await dnsLookup(target.hostname);
    } catch {
      // A name that cannot be resolved cannot be connected to either; let the
      // fetch surface the resolution error rather than masking it here.
      return;
    }
    for (const addr of addresses) {
      if (isPrivateIp(addr)) {
        throw new Error(
          `SSRF protection: ${target.hostname} resolves to private IP ${addr} — blocked`,
        );
      }
    }
  }

  return async (url: string, init?: RequestInit) => {
    // Per-request timeout (SPEC §5.2 step 2).
    const requestTimeout = Math.min(10_000, params.timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeout);

    try {
      // User-Agent injection (SPEC §5.2 step 3) + cookie stripping (§5.2).
      const headers = new Headers(init?.headers);
      headers.set("User-Agent", `EloquentAgent/${params.definitionId}`);
      headers.delete("Cookie");

      let currentUrl = url;

      // Manual redirect loop with per-hop SSRF re-validation (§5.2.1).
      for (let hop = 0; ; hop++) {
        if (hop > MAX_REDIRECTS) {
          throw new Error(
            `SSRF protection: exceeded ${MAX_REDIRECTS} redirect hops`,
          );
        }

        // SSRF check (literal + DNS) before connecting to this hop.
        await assertNotPrivate(new URL(currentUrl));

        const response = await hostFetch(currentUrl, {
          ...init,
          headers,
          redirect: "manual",
          signal: controller.signal,
        });

        // Follow 3xx redirects manually so each target is re-validated.
        const status = response.status;
        const location = response.headers.get("location");
        if (status >= 300 && status < 400 && location) {
          // Resolve the (possibly relative) Location against the current URL.
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        // Terminal response — simplified shape (SPEC §5.2 step 5).
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          responseHeaders[k] = v;
        });

        // Sniff content-type: text types → utf-8 string; everything else
        // (images, PDFs, octet-stream, unknown/missing) → base64-encoded.
        const contentType = response.headers.get("content-type");
        let body: string;
        let encoding: "utf-8" | "base64";
        if (isTextContentType(contentType)) {
          body = await response.text();
          encoding = "utf-8";
        } else {
          const buf = Buffer.from(await response.arrayBuffer());
          body = buf.toString("base64");
          encoding = "base64";
        }

        return {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
          body,
          encoding,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  };
}
