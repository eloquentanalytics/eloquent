import type { Context, MiddlewareHandler } from "hono";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createLogger, type Logger } from "eloquentsurfaces";

/**
 * Internal-call gate (SPEC §5.4). Layered ON TOP of the bearer middleware.
 *
 *   1. Source IP must be in `ipAllowlist` (comma-separated CIDRs).
 *   2. `X-Account-Internal-Auth: t=<unix-ms>,sig=<hex>` header must be present.
 *   3. |now - t| ≤ clockSkewSeconds * 1000.
 *   4. sig == HMAC-SHA256(secret, "<METHOD>\n<path>\nsha256-hex(rawBody)\n<t>").
 *
 * Boot-time config check: if either env var is unset, the middleware
 * returns 503 unconditionally and logs `not_configured`.
 */
export interface InternalGateOpts {
  ipAllowlist: string;
  secret: string;
  clockSkewSeconds: number;
  trustProxy: boolean;
  /**
   * Shared pino logger. When omitted, a default `service: "account"` logger
   * is created so the denial events still hit stdout / journald.
   */
  logger?: Logger;
}

export function createInternalGate(opts: InternalGateOpts): MiddlewareHandler {
  const configured = opts.ipAllowlist.length > 0 && opts.secret.length > 0;
  const cidrs = opts.ipAllowlist
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map(parseCidr);
  const log = opts.logger ?? createLogger({ service: "account" });

  function logDenied(reason: string, sourceIp: string, path: string): void {
    log.warn(
      {
        reason,
        source_ip: sourceIp,
        path,
      },
      "internal_gate_denied",
    );
  }

  return async (c, next) => {
    const sourceIp = resolveSourceIp(c, opts.trustProxy);

    if (!configured) {
      logDenied("not_configured", sourceIp, c.req.path);
      return c.json({ error: "Internal gate not configured" }, 503);
    }

    if (!ipInAnyCidr(sourceIp, cidrs)) {
      logDenied("ip_not_permitted", sourceIp, c.req.path);
      return c.json({ error: "Internal gate: source IP not permitted" }, 403);
    }

    const header = c.req.header("X-Account-Internal-Auth") ?? "";
    const parsed = parseAuthHeader(header);
    if (!parsed) {
      logDenied("missing_signature", sourceIp, c.req.path);
      return c.json({ error: "Internal gate: missing signature" }, 403);
    }
    const { t, sig } = parsed;

    const nowMs = Date.now();
    if (Math.abs(nowMs - t) > opts.clockSkewSeconds * 1000) {
      logDenied("stale_signature", sourceIp, c.req.path);
      return c.json({ error: "Internal gate: stale signature" }, 403);
    }

    const rawBody = await readRawBody(c);
    const bodyHash = createHash("sha256").update(rawBody).digest("hex");
    const path = pathWithQuery(c);
    const canonical = `${c.req.method.toUpperCase()}\n${path}\n${bodyHash}\n${t}`;
    const expected = createHmac("sha256", opts.secret).update(canonical).digest("hex");

    if (!constantTimeHexEqual(expected, sig)) {
      logDenied("bad_signature", sourceIp, c.req.path);
      return c.json({ error: "Internal gate: bad signature" }, 403);
    }

    await next();
  };
}

function parseAuthHeader(header: string): { t: number; sig: string } | null {
  if (!header) return null;
  const parts = header.split(",").map((p) => p.trim());
  let t: number | null = null;
  let sig: string | null = null;
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq < 0) return null;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") t = Number(v);
    else if (k === "sig") sig = v;
  }
  if (t == null || !Number.isFinite(t) || !sig) return null;
  if (!/^[0-9a-fA-F]+$/.test(sig)) return null;
  return { t, sig };
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

async function readRawBody(c: Context): Promise<Buffer> {
  // Cache the raw body on the context so the downstream handler can still
  // c.req.json() it. Hono's `c.req.raw.clone()` returns a fresh Request.
  const cloned = c.req.raw.clone();
  const buf = Buffer.from(await cloned.arrayBuffer());
  return buf;
}

function pathWithQuery(c: Context): string {
  // c.req.path is the path without query. Pull the query string off the URL.
  const url = new URL(c.req.url);
  return url.pathname + url.search;
}

function resolveSourceIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    // SPEC §16.8 — single-proxy Caddy topology trust model.
    //
    // We read the RIGHT-MOST entry of X-Forwarded-For, not the leftmost.
    // Why right-most? In the committed single-proxy topology:
    //
    //   Internet client → Caddy (single reverse proxy) → this service
    //
    // Caddy appends the connecting client's real IP as the LAST entry in XFF
    // before forwarding the request. Any XFF entries that arrived from the
    // internet (left-hand entries) could be spoofed by a client; the
    // right-most entry is the one Caddy itself wrote from its TCP connection,
    // which is trustworthy because only Caddy can reach this service.
    //
    // If the deployment topology changes to multiple hops, the correct fix is
    // a configurable INTERNAL_TRUSTED_HOPS count — do NOT silently change
    // this behaviour. See SPEC §16.8 for the documented invariant.
    const xff = c.req.header("X-Forwarded-For") ?? "";
    if (xff) {
      const parts = xff.split(",").map((p) => p.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  // Hono/Node: pull socket peer from the underlying request when available.
  // The @hono/node-server adapter attaches the original IncomingMessage as
  // `c.env.incoming` on Hono v4. Fall back to the (rare) `c.req.raw` socket.
  const env = (c as { env?: { incoming?: { socket?: { remoteAddress?: string } } } }).env;
  return env?.incoming?.socket?.remoteAddress ?? "";
}

// --- CIDR matching ---------------------------------------------------------

interface ParsedCidr {
  family: 4 | 6;
  network: bigint;
  prefixLen: number;
  mask: bigint;
}

function parseCidr(text: string): ParsedCidr {
  const slash = text.indexOf("/");
  const addrStr = slash >= 0 ? text.slice(0, slash) : text;
  const prefix = slash >= 0 ? Number(text.slice(slash + 1)) : -1;

  if (addrStr.includes(":")) {
    const bits = ipv6ToBigInt(addrStr);
    const prefixLen = prefix < 0 ? 128 : prefix;
    const mask = prefixLen === 0 ? 0n : ((1n << 128n) - (1n << (128n - BigInt(prefixLen))));
    return { family: 6, network: bits & mask, prefixLen, mask };
  }
  const bits = ipv4ToBigInt(addrStr);
  const prefixLen = prefix < 0 ? 32 : prefix;
  const mask = prefixLen === 0 ? 0n : ((1n << 32n) - (1n << (32n - BigInt(prefixLen))));
  return { family: 4, network: bits & mask, prefixLen, mask };
}

function ipv4ToBigInt(addr: string): bigint {
  const parts = addr.split(".");
  if (parts.length !== 4) throw new Error(`Invalid IPv4: ${addr}`);
  let n = 0n;
  for (const p of parts) {
    const oct = Number(p);
    if (!Number.isInteger(oct) || oct < 0 || oct > 255) throw new Error(`Invalid IPv4: ${addr}`);
    n = (n << 8n) | BigInt(oct);
  }
  return n;
}

function ipv6ToBigInt(addr: string): bigint {
  // Handle ::ffff:1.2.3.4 (mapped v4) by extracting the v4 tail.
  const lower = addr.toLowerCase().replace(/^\[|\]$/g, "");
  const trimmed = lower.startsWith("::ffff:") && lower.includes(".")
    ? `::ffff:${ipv4ToBigInt(lower.slice("::ffff:".length)).toString(16)}`
    : lower;

  const [head, tail] = trimmed.includes("::") ? trimmed.split("::") : [trimmed, ""];
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const missing = 8 - (headParts.length + tailParts.length);
  if (missing < 0) throw new Error(`Invalid IPv6: ${addr}`);
  const fullParts = [
    ...headParts,
    ...Array<string>(missing).fill("0"),
    ...tailParts,
  ];
  let n = 0n;
  for (const p of fullParts) {
    const hex = p === "" ? "0" : p;
    const v = parseInt(hex, 16);
    if (Number.isNaN(v) || v < 0 || v > 0xffff) throw new Error(`Invalid IPv6: ${addr}`);
    n = (n << 16n) | BigInt(v);
  }
  return n;
}

function ipInAnyCidr(ip: string, cidrs: ParsedCidr[]): boolean {
  if (!ip) return false;
  let candidate4: bigint | null = null;
  let candidate6: bigint | null = null;
  try {
    if (ip.includes(":")) {
      candidate6 = ipv6ToBigInt(ip);
      // Also derive an IPv4 candidate if the address is ::ffff:a.b.c.d.
      const lower = ip.toLowerCase();
      if (lower.startsWith("::ffff:") && lower.includes(".")) {
        candidate4 = ipv4ToBigInt(lower.slice("::ffff:".length));
      }
    } else {
      candidate4 = ipv4ToBigInt(ip);
    }
  } catch {
    return false;
  }

  for (const c of cidrs) {
    if (c.family === 4 && candidate4 != null && (candidate4 & c.mask) === c.network) return true;
    if (c.family === 6 && candidate6 != null && (candidate6 & c.mask) === c.network) return true;
  }
  return false;
}

