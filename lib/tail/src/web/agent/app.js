/**
 * Agent console JavaScript for the tail service.
 *
 * Plain ESM, zero dependencies. Calls the tail API via fetch.
 * Auth modes: session cookie (checked first) or Bearer token.
 * Supports three streaming transports: WebSocket, SSE, NDJSON.
 */

const $ = (id) => document.getElementById(id);

const session = {
  mode: null,
  apiKey: sessionStorage.getItem("eq_tail_api_key") || "",
};

/** Active stream handle — WebSocket, EventSource, or AbortController. */
let activeStream = null;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function authHeaders() {
  const headers = {};
  if (session.mode === "apikey") {
    headers.authorization = `Bearer ${session.apiKey}`;
  }
  return headers;
}

async function api(method, path, body) {
  const headers = authHeaders();
  const init = { method, headers };
  if (session.mode !== "apikey") {
    init.credentials = "include";
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(path, init);
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { error: err.message } };
  }
}

function showJson(el, result) {
  const pre = document.createElement("pre");
  pre.className = result.ok ? "status-ok" : "status-err";
  pre.textContent = `${result.status} ${result.ok ? "OK" : "ERROR"}\n${JSON.stringify(result.data, null, 2)}`;
  el.replaceChildren(pre);
}

function showTable(el, columns, rows, opts) {
  if (!rows || rows.length === 0) {
    el.replaceChildren(Object.assign(document.createElement("p"), {
      className: "muted",
      textContent: "No results.",
    }));
    return;
  }
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tr = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = col.label;
    tr.appendChild(th);
  }
  thead.appendChild(tr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const rtr = document.createElement("tr");
    for (const col of columns) {
      const td = document.createElement("td");
      td.title = String(row[col.key] ?? "");
      if (col.render) {
        col.render(td, row);
      } else {
        td.textContent = col.fmt ? col.fmt(row[col.key]) : String(row[col.key] ?? "\u2014");
      }
      rtr.appendChild(td);
    }
    tbody.appendChild(rtr);
  }
  table.appendChild(tbody);

  const wrapper = document.createElement("div");
  const count = document.createElement("p");
  count.className = "muted";
  count.textContent = `${rows.length} result${rows.length !== 1 ? "s" : ""}`;
  wrapper.appendChild(count);
  wrapper.appendChild(table);
  el.replaceChildren(wrapper);
}

// ---------------------------------------------------------------------------
// Stream output
// ---------------------------------------------------------------------------

const streamOutput = $("stream-output");

function appendLog(line) {
  const text = typeof line === "string" ? line : JSON.stringify(line);
  streamOutput.textContent += text + "\n";
  streamOutput.scrollTop = streamOutput.scrollHeight;
}

function clearLog() {
  streamOutput.textContent = "";
}

function setStreamStatus(msg, ok) {
  const el = $("stream-status");
  el.innerHTML = `<span class="status ${ok ? "status-ok" : "status-err"}">${msg}</span>`;
}

// ---------------------------------------------------------------------------
// Build query params for /api/tail
// ---------------------------------------------------------------------------

function tailParams(form) {
  const fd = new FormData(form);
  const params = new URLSearchParams();
  for (const [k, v] of fd.entries()) {
    if (v && k !== "transport") params.set(k, v);
  }
  return params;
}

// ---------------------------------------------------------------------------
// Transport: WebSocket
// ---------------------------------------------------------------------------

function startWebSocket(params) {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/api/tail?${params}`;

  // Pass bearer token via Sec-WebSocket-Protocol if using API key auth.
  const protocols = session.mode === "apikey"
    ? [`bearer-${session.apiKey}`]
    : undefined;

  const ws = new WebSocket(url, protocols);

  ws.addEventListener("open", () => {
    setStreamStatus("WebSocket connected", true);
  });

  ws.addEventListener("message", (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      appendLog(parsed);
    } catch {
      appendLog(evt.data);
    }
  });

  ws.addEventListener("close", (evt) => {
    setStreamStatus(`WebSocket closed (code ${evt.code})`, false);
    resetToggle();
  });

  ws.addEventListener("error", () => {
    setStreamStatus("WebSocket error", false);
    resetToggle();
  });

  return ws;
}

// ---------------------------------------------------------------------------
// Transport: SSE (EventSource)
// ---------------------------------------------------------------------------

function startSSE(params) {
  // EventSource does not support custom headers. For cookie auth it works
  // natively. For API key auth we pass the token as a query param fallback.
  if (session.mode === "apikey") {
    params.set("access_token", session.apiKey);
  }

  const url = `/api/tail?${params}&transport=sse`;
  const es = new EventSource(url, { withCredentials: true });

  es.addEventListener("open", () => {
    setStreamStatus("SSE connected", true);
  });

  es.addEventListener("log", (evt) => {
    try {
      appendLog(JSON.parse(evt.data));
    } catch {
      appendLog(evt.data);
    }
  });

  es.addEventListener("error", () => {
    if (es.readyState === EventSource.CLOSED) {
      setStreamStatus("SSE closed", false);
      resetToggle();
    } else {
      setStreamStatus("SSE reconnecting...", false);
    }
  });

  return es;
}

// ---------------------------------------------------------------------------
// Transport: NDJSON (fetch + ReadableStream)
// ---------------------------------------------------------------------------

function startNDJSON(params) {
  const controller = new AbortController();
  const headers = authHeaders();

  const url = `/api/tail?${params}&transport=ndjson`;

  fetch(url, {
    headers,
    credentials: session.mode !== "apikey" ? "include" : undefined,
    signal: controller.signal,
  }).then(async (res) => {
    if (!res.ok) {
      setStreamStatus(`NDJSON error: ${res.status}`, false);
      resetToggle();
      return;
    }
    setStreamStatus("NDJSON streaming", true);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop(); // keep incomplete trailing line
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          appendLog(JSON.parse(line));
        } catch {
          appendLog(line);
        }
      }
    }

    setStreamStatus("NDJSON stream ended", false);
    resetToggle();
  }).catch((err) => {
    if (err.name !== "AbortError") {
      setStreamStatus(`NDJSON error: ${err.message}`, false);
    }
    resetToggle();
  });

  return controller;
}

// ---------------------------------------------------------------------------
// Stream lifecycle
// ---------------------------------------------------------------------------

function stopStream() {
  if (!activeStream) return;
  if (activeStream instanceof WebSocket) {
    activeStream.close();
  } else if (activeStream instanceof EventSource) {
    activeStream.close();
  } else if (activeStream instanceof AbortController) {
    activeStream.abort();
  }
  activeStream = null;
}

function resetToggle() {
  const btn = $("stream-toggle");
  btn.textContent = "Start";
  activeStream = null;
}

$("stream-form").addEventListener("submit", (e) => {
  e.preventDefault();

  // Toggle off
  if (activeStream) {
    stopStream();
    setStreamStatus("Stopped", false);
    resetToggle();
    return;
  }

  clearLog();
  const params = tailParams(e.target);
  const transport = new FormData(e.target).get("transport");

  switch (transport) {
    case "websocket":
      activeStream = startWebSocket(params);
      break;
    case "sse":
      activeStream = startSSE(params);
      break;
    case "ndjson":
      activeStream = startNDJSON(params);
      break;
  }

  $("stream-toggle").textContent = "Stop";
});

// ---------------------------------------------------------------------------
// Auth bootstrap
// ---------------------------------------------------------------------------

async function bootstrap() {
  const r = await api("GET", "/api/auth/me");
  const statusEl = $("auth-status");
  const signinEl = $("signin-link");
  const signoutEl = $("signout-link");
  const unauthEl = $("unauth-landing");
  const consoleEl = $("console");
  const authed = (r.ok && r.data) || !!session.apiKey;

  // The full console + endpoint catalog + password form are gated behind any
  // auth signal so the unauthenticated page stays a minimal, low-fingerprint
  // landing (see index.html comment near #unauth-landing).
  if (unauthEl) unauthEl.hidden = authed;
  if (consoleEl) consoleEl.hidden = !authed;

  if (r.ok && r.data) {
    session.mode = "session";
    statusEl.innerHTML = `<span class="status status-ok">Authenticated${r.data.email ? " as " + r.data.email : r.data.ip ? " via IP " + r.data.ip : ""}</span>`;
    if (signinEl) signinEl.hidden = true;
    if (signoutEl) signoutEl.hidden = false;
  } else if (session.apiKey) {
    session.mode = "apikey";
    statusEl.innerHTML = `<span class="status status-ok">Connected via API key</span>`;
  } else {
    statusEl.innerHTML = `<span class="status status-err">Not authenticated</span>`;
  }
}

$("apikey-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const key = new FormData(e.target).get("apikey");
  if (!key) return;
  session.apiKey = key;
  session.mode = "apikey";
  sessionStorage.setItem("eq_tail_api_key", key);
  $("apikey-form").hidden = true;
  $("auth-status").innerHTML = `<span class="status status-ok">Connected via API key</span>`;
});

// ---------------------------------------------------------------------------
// Connections list
// ---------------------------------------------------------------------------

async function loadConnections() {
  const r = await api("GET", "/api/connections");
  const out = $("connections-output");
  if (!r.ok) { showJson(out, r); return; }

  const rows = r.data?.connections ?? r.data ?? [];
  showTable(out, [
    { key: "id", label: "ID" },
    { key: "remote_addr", label: "Remote" },
    { key: "transport", label: "Transport" },
    { key: "service", label: "Service" },
    { key: "level", label: "Level" },
    { key: "connected_at", label: "Connected" },
    {
      key: "_actions",
      label: "Actions",
      render(td, row) {
        const btn = document.createElement("button");
        btn.className = "danger";
        btn.textContent = "Disconnect";
        btn.type = "button";
        btn.setAttribute("aria-label", `Force disconnect connection ${row.id}`);
        btn.addEventListener("click", async () => {
          const r2 = await api("DELETE", `/api/connections/${encodeURIComponent(row.id)}`);
          if (r2.ok) loadConnections();
          else showJson(out, r2);
        });
        td.appendChild(btn);
      },
    },
  ], rows);
}

$("refresh-connections").addEventListener("click", loadConnections);

// ---------------------------------------------------------------------------
// Whitelist list
// ---------------------------------------------------------------------------

async function loadWhitelist() {
  const r = await api("GET", "/api/whitelist");
  const out = $("whitelist-output");
  if (!r.ok) { showJson(out, r); return; }

  const rows = r.data?.entries ?? r.data ?? [];
  showTable(out, [
    { key: "id", label: "ID" },
    { key: "label", label: "Label" },
    { key: "type", label: "Type" },
    { key: "ip", label: "IP" },
    { key: "created_at", label: "Created" },
    {
      key: "_actions",
      label: "Actions",
      render(td, row) {
        const btn = document.createElement("button");
        btn.className = "danger";
        btn.textContent = "Remove";
        btn.type = "button";
        btn.setAttribute("aria-label", `Remove whitelist entry ${row.label || row.id}`);
        btn.addEventListener("click", async () => {
          const r2 = await api("DELETE", `/api/whitelist/${encodeURIComponent(row.id)}`);
          if (r2.ok) loadWhitelist();
          else showJson(out, r2);
        });
        td.appendChild(btn);
      },
    },
  ], rows);
}

$("refresh-whitelist").addEventListener("click", loadWhitelist);

// ---------------------------------------------------------------------------
// Add whitelist entry
// ---------------------------------------------------------------------------

$("whitelist-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const label = fd.get("label");
  const token = fd.get("token");
  if (!label || !token) return;

  const r = await api("POST", "/api/whitelist", { label, token });
  const out = $("whitelist-add-output");
  showJson(out, r);
  if (r.ok) {
    e.target.reset();
    loadWhitelist();
  }
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

bootstrap();
loadConnections();
loadWhitelist();
