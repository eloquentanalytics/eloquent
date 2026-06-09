#!/usr/bin/env node
/**
 * End-to-end smoke for the live tail service.
 *
 * Verifies the three things the unit tests cannot:
 *   1. /health returns 200 with journal:"following" — NOT "stopped" and NOT
 *      a 503.
 *   2. /api/tail accepts a real WebSocket upgrade (token via ?token=).
 *   3. The journal reader is actually delivering frames — we curl /health
 *      a few times with marker request ids and wait to see those markers
 *      come back through the WebSocket stream.
 *
 * Usage:
 *
 *   node scripts/smoke-prod.mjs --token=eqk-tail-... [--host=tail.eloquentanalytics.com]
 *
 * Or via env:
 *
 *   ELOQUENT_API_KEY__TAIL=eqk-... node scripts/smoke-prod.mjs
 *
 * No deps beyond the Node standard library (Node 22+ ships WebSocket as a
 * global). Exits 0 on success, 1 with a clear reason on failure.
 */

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// ---------------------------------------------------------------------------
// Arg + env parsing
// ---------------------------------------------------------------------------

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    if (!arg.startsWith("--")) return [arg, true];
    const eq = arg.indexOf("=");
    if (eq === -1) return [arg.slice(2), true];
    return [arg.slice(2, eq), arg.slice(eq + 1)];
  }),
);

const token = args.token ?? process.env.ELOQUENT_API_KEY__TAIL ?? "";
const host = args.host ?? "tail.eloquentanalytics.com";
const httpUrl = `https://${host}`;
const wsUrl = `wss://${host}`;

if (!token) {
  console.error(
    "smoke-prod: no token supplied. Pass --token=... or set ELOQUENT_API_KEY__TAIL.",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fail(reason) {
  console.error(`smoke-prod FAIL: ${reason}`);
  process.exit(1);
}

function ok(msg) {
  console.log(`smoke-prod ok: ${msg}`);
}

async function fetchJson(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // leave body null; report raw text
  }
  return { status: res.status, body, text };
}

// ---------------------------------------------------------------------------
// Step 1: /health
// ---------------------------------------------------------------------------

async function checkHealth() {
  const url = `${httpUrl}/health`;
  console.log(`smoke-prod: GET ${url}`);
  const { status, body, text } = await fetchJson(url);
  if (status !== 200) {
    fail(`/health returned HTTP ${status} (expected 200). Body: ${text}`);
  }
  if (!body || typeof body !== "object") {
    fail(`/health body was not JSON: ${text}`);
  }
  if (body.journal === "stopped") {
    fail(
      `/health reports journal:"stopped" — the reader's child has exited. ` +
        `Check the service logs for "journald reader exited".`,
    );
  }
  if (body.journal !== "following") {
    fail(
      `/health reports journal:"${body.journal}" (expected "following"). ` +
        `Body: ${text}`,
    );
  }
  if (body.db !== "ok") {
    fail(`/health reports db:"${body.db}" (expected "ok"). Body: ${text}`);
  }
  ok(`/health → status="${body.status}", journal="${body.journal}", db="${body.db}"`);
}

// ---------------------------------------------------------------------------
// Step 2: WS connect
// ---------------------------------------------------------------------------

function openTailWebSocket() {
  const url = `${wsUrl}/api/tail?token=${encodeURIComponent(
    token,
  )}&service=*&level=info&transport=websocket`;
  console.log(`smoke-prod: WS ${url.replace(token, "<redacted>")}`);

  const ws = new WebSocket(url);

  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("ws open timeout after 10s")),
      10_000,
    );
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", (evt) => {
      clearTimeout(timer);
      reject(new Error(`ws error: ${evt?.message ?? "unknown"}`));
    });
    ws.addEventListener("close", (evt) => {
      clearTimeout(timer);
      reject(
        new Error(
          `ws closed before open: code=${evt.code} reason=${evt.reason || "(none)"}`,
        ),
      );
    });
  });

  return { ws, opened };
}

// ---------------------------------------------------------------------------
// Step 3+4: generate broadcastable log entries by hitting /health, then
//           watch the WS for those markers
// ---------------------------------------------------------------------------

async function provokeAndWait(ws) {
  const markers = [randomUUID(), randomUUID(), randomUUID()];
  const seen = new Set();
  const matchedFrames = [];

  ws.addEventListener("message", (evt) => {
    let frame;
    try {
      frame =
        typeof evt.data === "string"
          ? JSON.parse(evt.data)
          : JSON.parse(evt.data.toString());
    } catch {
      return;
    }
    // /health emits a structured http_request entry via installHonoLogging.
    // The marker rides on the X-Request-Id header → request_id field.
    const requestId =
      frame?.fields?.request_id ??
      frame?.fields?.requestId ??
      null;
    if (requestId && markers.includes(requestId) && !seen.has(requestId)) {
      seen.add(requestId);
      matchedFrames.push(frame);
    }
  });

  // Fire the three /health requests in parallel with marker request ids.
  await Promise.all(
    markers.map((id) =>
      fetch(`${httpUrl}/health`, {
        headers: { "X-Request-Id": id },
      }).catch(() => {
        /* network blips don't fail the smoke — we still wait for frames */
      }),
    ),
  );
  console.log(
    `smoke-prod: sent 3 marker requests with X-Request-Id: ${markers.join(", ")}`,
  );

  // Wait up to 15s for at least one marker to arrive over the WS.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && seen.size === 0) {
    await delay(250);
  }

  if (seen.size === 0) {
    fail(
      `no frames matching any of the ${markers.length} marker request_ids ` +
        `arrived on the WebSocket within 15s. The reader may be dark.`,
    );
  }

  ok(
    `received ${seen.size}/${markers.length} marker frame(s) over the WebSocket`,
  );
  console.log(
    `smoke-prod: first matched frame: ${JSON.stringify(matchedFrames[0])}`,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  await checkHealth();

  const { ws, opened } = openTailWebSocket();
  await opened;
  ok("WebSocket opened");

  try {
    await provokeAndWait(ws);
  } finally {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }

  ok("all checks passed");
  process.exit(0);
}

main().catch((err) => {
  fail(err?.message ?? String(err));
});
