/**
 * Human dashboard JavaScript for the tail service.
 *
 * Plain ESM, zero dependencies. Real-time log viewer with WebSocket
 * streaming, filter controls, and responsive mobile/desktop layouts.
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const $id = (id) => document.getElementById(id);

// --- Constants ---
const MAX_DOM_ENTRIES = 5000;
const RECONNECT_BASE = 1000;
const RECONNECT_MAX = 30000;
const DEBOUNCE_MS = 300;
const SVC_ABBR = { account: "acc", agents: "agt", caddy: "cdy", jobs: "jbs", list: "lst", lookup: "lkp", models: "mdl", polls: "pol", redis: "rds", surfaces: "srf", tail: "tal" };
const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"];

// --- State ---
let ws = null;
let reconnectDelay = RECONNECT_BASE;
let reconnectTimer = null;
let connectedAt = null;
let lineCount = 0;
let autoScroll = true;
let isMobile = window.matchMedia("(max-width: 767px)").matches;
let wakeLock = null;
let authToken = null;
let patternTimer = null;
let fieldFilters = []; // [{key, value}]
let drawerOpen = false;

// --- Filter state ---
function getFilters() {
  const services = [];
  for (const cb of $$(".svc-chip input")) {
    if (cb.checked) services.push(cb.closest(".svc-chip").dataset.svc);
  }
  const level = $(".lvl-pill.active")?.dataset.level || "info";
  const pattern = $id("pattern-input").value.trim();
  const f = { service: services.join(","), level };
  if (pattern) f.pattern = pattern;
  if (fieldFilters.length) {
    f.field = fieldFilters.map((ff) => `${ff.key}:${ff.value}`);
  }
  return f;
}

function filterSummary() {
  const f = getFilters();
  let s = `svc=${f.service || "*"} lvl>=${f.level}`;
  if (f.pattern) s += ` "${f.pattern}"`;
  if (f.field) s += ` +${f.field.length} fields`;
  return s;
}

// --- Auth ---
function resolveToken() {
  const hash = location.hash;
  if (hash.startsWith("#token=")) {
    authToken = hash.slice(7);
    history.replaceState(null, "", location.pathname);
  }
}

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const f = getFilters();
  const params = new URLSearchParams();
  if (f.service) params.set("service", f.service);
  if (f.level) params.set("level", f.level);
  if (f.pattern) params.set("pattern", f.pattern);
  if (f.field) for (const fv of f.field) params.append("field", fv);
  let url = `${proto}//${location.host}/api/tail?${params}`;
  if (authToken) url += `&token=${encodeURIComponent(authToken)}`;
  return url;
}

function authHeaders() {
  const h = {};
  if (authToken) h["Authorization"] = `Bearer ${authToken}`;
  return h;
}

// --- Connection ---
function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  setConnState("reconnecting");
  try {
    ws = new WebSocket(wsUrl());
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    connectedAt = Date.now();
    reconnectDelay = RECONNECT_BASE;
    setConnState("connected");
    $id("status-transport").textContent = "WebSocket";
    requestWakeLock();
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "pong" || msg.type === "filter_ack") return;
      appendLogEntry(msg);
    } catch { /* ignore non-JSON */ }
  };

  ws.onclose = () => {
    setConnState("disconnected");
    releaseWakeLock();
    scheduleReconnect();
  };

  ws.onerror = () => {
    ws.close();
  };
}

function disconnect() {
  clearTimeout(reconnectTimer);
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  setConnState("disconnected");
  releaseWakeLock();
}

function scheduleReconnect() {
  reconnectTimer = setTimeout(() => {
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX);
    connect();
  }, reconnectDelay);
}

function sendFilterUpdate() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const f = getFilters();
  ws.send(JSON.stringify({ type: "filter", ...f }));
  $id("status-filters").textContent = filterSummary();
}

function setConnState(state) {
  const dot = $id("conn-dot");
  dot.className = "conn-dot " + state;
  dot.title = state;
  $id("reconnect-btn").hidden = state === "connected";
}

// --- Duration ticker ---
setInterval(() => {
  if (!connectedAt) return;
  const s = Math.floor((Date.now() - connectedAt) / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  $id("status-duration").textContent = h > 0 ? `${h}h${m % 60}m` : m > 0 ? `${m}m${s % 60}s` : `${s}s`;
}, 1000);

// --- Log rendering ---
function appendLogEntry(entry) {
  lineCount++;
  $id("status-lines").textContent = `${lineCount} lines`;

  const el = document.createElement("div");
  el.className = "log-entry";
  el.dataset.service = entry.service || "";
  el.dataset.level = entry.level || "info";

  const svc = entry.service || "unknown";
  const lvl = entry.level || "info";
  const msg = entry.msg || "";
  const ts = entry.ts ? new Date(entry.ts).toLocaleTimeString() : "";
  const abbr = SVC_ABBR[svc] || svc.slice(0, 3);

  // Severity dot (mobile)
  const dot = document.createElement("span");
  dot.className = "log-dot";
  dot.style.background = `var(--lvl-${lvl})`;
  el.appendChild(dot);

  // Severity badge (desktop)
  const badge = document.createElement("span");
  badge.className = `log-level log-level-${lvl}`;
  badge.textContent = lvl;
  el.appendChild(badge);

  // Service chip
  const chip = document.createElement("span");
  chip.className = `log-svc log-svc-${svc}`;
  chip.textContent = isMobile ? abbr : svc;
  el.appendChild(chip);

  // Timestamp (desktop)
  const tsEl = document.createElement("span");
  tsEl.className = "log-ts";
  tsEl.textContent = ts;
  el.appendChild(tsEl);

  // Message
  const msgEl = document.createElement("span");
  msgEl.className = "log-msg";
  msgEl.textContent = msg;
  el.appendChild(msgEl);

  // Detail (expanded)
  const detail = document.createElement("div");
  detail.className = "log-detail";
  detail.innerHTML = buildDetail(entry);
  el.appendChild(detail);

  // Click to expand
  el.addEventListener("click", (e) => {
    if (e.target.closest(".copy-json-btn") || e.target.closest(".clickable-rid")) return;
    el.classList.toggle("expanded");
  });

  const container = $id("log-entries");
  container.appendChild(el);

  // DOM recycling
  while (container.children.length > MAX_DOM_ENTRIES) {
    container.removeChild(container.firstChild);
  }

  // Auto-scroll
  if (autoScroll) {
    const scroll = $id("log-scroll");
    scroll.scrollTop = scroll.scrollHeight;
  }
}

function buildDetail(entry) {
  let html = "";
  if (entry.ts) html += `<div class="field-row"><span class="field-key">timestamp</span><span class="field-val">${entry.ts}</span></div>`;
  if (entry.cursor) html += `<div class="field-row"><span class="field-key">cursor</span><span class="field-val">${entry.cursor}</span></div>`;
  if (entry.container) html += `<div class="field-row"><span class="field-key">container</span><span class="field-val">${entry.container}</span></div>`;

  if (entry.fields && typeof entry.fields === "object") {
    for (const [k, v] of Object.entries(entry.fields)) {
      const val = String(v);
      const isRid = k === "request_id";
      const valHtml = isRid
        ? `<span class="clickable-rid" data-rid="${val}">${val}</span>`
        : val;
      html += `<div class="field-row"><span class="field-key">${k}</span><span class="field-val">${valHtml}</span></div>`;
    }
  }

  html += `<pre>${JSON.stringify(entry, null, 2)}</pre>`;
  html += `<button type="button" class="copy-json-btn" data-json='${JSON.stringify(entry).replace(/'/g, "&#39;")}'>Copy JSON</button>`;
  return html;
}

// --- Event delegation for detail actions ---
$id("log-entries").addEventListener("click", (e) => {
  const rid = e.target.closest(".clickable-rid");
  if (rid) {
    e.stopPropagation();
    $id("pattern-input").value = rid.dataset.rid;
    sendFilterUpdate();
    return;
  }
  const copyBtn = e.target.closest(".copy-json-btn");
  if (copyBtn) {
    e.stopPropagation();
    navigator.clipboard.writeText(copyBtn.dataset.json).then(() => {
      copyBtn.textContent = "Copied!";
      setTimeout(() => { copyBtn.textContent = "Copy JSON"; }, 1500);
    });
  }
});

// --- Auto-scroll detection ---
$id("log-scroll").addEventListener("scroll", () => {
  const el = $id("log-scroll");
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  autoScroll = atBottom;
  $id("jump-bottom").hidden = atBottom;
});

$id("jump-bottom").addEventListener("click", () => {
  const el = $id("log-scroll");
  el.scrollTop = el.scrollHeight;
  autoScroll = true;
  $id("jump-bottom").hidden = true;
});

// --- Filter controls ---
for (const cb of $$(".svc-chip input")) {
  cb.addEventListener("change", () => sendFilterUpdate());
}

for (const pill of $$(".lvl-pill")) {
  pill.addEventListener("click", () => {
    for (const p of $$(".lvl-pill")) p.classList.remove("active");
    pill.classList.add("active");
    sendFilterUpdate();
  });
}

$id("pattern-input").addEventListener("input", () => {
  clearTimeout(patternTimer);
  patternTimer = setTimeout(() => sendFilterUpdate(), DEBOUNCE_MS);
});

$id("field-add").addEventListener("click", () => {
  const key = $id("field-key").value.trim();
  const val = $id("field-value").value.trim();
  if (!key || !val) return;
  fieldFilters.push({ key, value: val });
  $id("field-key").value = "";
  $id("field-value").value = "";
  renderFieldTags();
  sendFilterUpdate();
});

function renderFieldTags() {
  const container = $id("field-tags");
  container.innerHTML = "";
  fieldFilters.forEach((ff, i) => {
    const tag = document.createElement("span");
    tag.className = "field-tag";
    tag.innerHTML = `${ff.key}=${ff.value} <button type="button" data-idx="${i}" aria-label="Remove">&times;</button>`;
    container.appendChild(tag);
  });
}

$id("field-tags").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  fieldFilters.splice(Number(btn.dataset.idx), 1);
  renderFieldTags();
  sendFilterUpdate();
});

$id("reconnect-btn").addEventListener("click", () => {
  disconnect();
  connect();
});

// --- Tabs ---
for (const tab of $$(".tab")) {
  tab.addEventListener("click", () => {
    for (const t of $$(".tab")) t.classList.remove("active");
    tab.classList.add("active");
    const name = tab.dataset.tab;
    $id("tab-logs").hidden = name !== "logs";
    for (const p of $$(".tab-panel")) p.hidden = true;
    const panel = $id(`tab-${name}`);
    if (panel) panel.hidden = false;
    if (name === "whitelist") loadWhitelist();
    if (name === "connections") loadConnections();
  });
}

// --- Mobile filter drawer ---
$id("filter-toggle")?.addEventListener("click", () => {
  drawerOpen = !drawerOpen;
  $id("filter-drawer").classList.toggle("open", drawerOpen);
  $id("filter-drawer").hidden = !drawerOpen;
});

$id("drawer-handle")?.addEventListener("click", () => {
  drawerOpen = false;
  $id("filter-drawer").classList.remove("open");
  $id("filter-drawer").hidden = true;
});

// --- Desktop sidebar: clone filter controls ---
function setupDesktopSidebar() {
  const sidebar = $id("sidebar");
  if (!sidebar || isMobile) return;
  // Move filter drawer contents into sidebar for desktop
  const drawer = $id("filter-drawer");
  const body = drawer.querySelector(".drawer-body");
  if (!body) return;
  sidebar.innerHTML = "";
  for (const child of [...body.children]) {
    sidebar.appendChild(child.cloneNode(true));
  }
  // Rebind events on cloned elements
  for (const cb of sidebar.querySelectorAll(".svc-chip input")) {
    const svc = cb.closest(".svc-chip").dataset.svc;
    // Sync with source
    const src = drawer.querySelector(`.svc-chip[data-svc="${svc}"] input`);
    cb.checked = src ? src.checked : true;
    cb.addEventListener("change", () => {
      if (src) src.checked = cb.checked;
      sendFilterUpdate();
    });
  }
  for (const pill of sidebar.querySelectorAll(".lvl-pill")) {
    pill.addEventListener("click", () => {
      for (const p of sidebar.querySelectorAll(".lvl-pill")) p.classList.remove("active");
      for (const p of $$(".lvl-pill")) p.classList.remove("active");
      pill.classList.add("active");
      // Sync drawer
      const drawerPill = drawer.querySelector(`.lvl-pill[data-level="${pill.dataset.level}"]`);
      if (drawerPill) drawerPill.classList.add("active");
      sendFilterUpdate();
    });
  }
  const sidebarPattern = sidebar.querySelector("#pattern-input");
  if (sidebarPattern) {
    sidebarPattern.removeAttribute("id");
    sidebarPattern.addEventListener("input", () => {
      $id("pattern-input").value = sidebarPattern.value;
      clearTimeout(patternTimer);
      patternTimer = setTimeout(() => sendFilterUpdate(), DEBOUNCE_MS);
    });
  }
}

// --- Responsive ---
const mql = window.matchMedia("(max-width: 767px)");
mql.addEventListener("change", (e) => {
  isMobile = e.matches;
  document.body.classList.toggle("mobile", isMobile);
  if (!isMobile) {
    setupDesktopSidebar();
    $id("filter-drawer").hidden = true;
    $id("filter-drawer").classList.remove("open");
    drawerOpen = false;
  }
});
document.body.classList.toggle("mobile", isMobile);

// --- Wake lock ---
async function requestWakeLock() {
  if (!isMobile || !("wakeLock" in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    $id("wake-indicator").hidden = false;
    wakeLock.addEventListener("release", () => {
      $id("wake-indicator").hidden = true;
    });
  } catch { /* not supported or denied */ }
}

function releaseWakeLock() {
  if (wakeLock) { wakeLock.release(); wakeLock = null; }
  $id("wake-indicator").hidden = true;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && ws?.readyState === WebSocket.OPEN) {
    requestWakeLock();
  }
});

// --- Whitelist management (desktop only) ---
async function loadWhitelist() {
  const r = await fetch("/api/whitelist", { headers: authHeaders(), credentials: "include" });
  const out = $id("wl-output");
  if (!r.ok) { out.innerHTML = '<p class="muted">Not authorized or error loading whitelist.</p>'; return; }
  const data = await r.json();
  const entries = data.entries || [];
  if (!entries.length) { out.innerHTML = '<p class="muted">No whitelist entries.</p>'; return; }

  let html = '<table><thead><tr><th>Label</th><th>Type</th><th>Scopes</th><th>Active</th><th>Expires</th><th></th></tr></thead><tbody>';
  for (const e of entries) {
    const scopes = typeof e.scopes === "object" ? JSON.stringify(e.scopes) : String(e.scopes);
    const exp = e.expires_at ? new Date(e.expires_at).toLocaleDateString() : "never";
    html += `<tr>`;
    html += `<td>${e.label}</td>`;
    html += `<td>${e.auth_type || "token"}</td>`;
    html += `<td><code>${scopes}</code></td>`;
    html += `<td>${e.is_active ? "yes" : "no"}</td>`;
    html += `<td>${exp}</td>`;
    html += `<td><button class="btn-sm danger" data-wl-del="${e.id}">Revoke</button></td>`;
    html += `</tr>`;
  }
  html += "</tbody></table>";
  out.innerHTML = html;

  for (const btn of out.querySelectorAll("[data-wl-del]")) {
    btn.addEventListener("click", async () => {
      await fetch(`/api/whitelist/${btn.dataset.wlDel}`, { method: "DELETE", headers: authHeaders(), credentials: "include" });
      loadWhitelist();
    });
  }
}

$id("wl-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const svcs = fd.get("services")?.trim();
  const body = {
    label: fd.get("label"),
    token: fd.get("token"),
    scopes: {
      services: svcs === "*" || !svcs ? "*" : svcs.split(",").map((s) => s.trim()),
      level: fd.get("level") || "info",
    },
  };
  const exp = fd.get("expires_at");
  if (exp) body.expires_at = new Date(exp).toISOString();

  const r = await fetch("/api/whitelist", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  if (r.ok) { e.target.reset(); loadWhitelist(); }
});

// --- Connections management (desktop only) ---
async function loadConnections() {
  const r = await fetch("/api/connections", { headers: authHeaders(), credentials: "include" });
  const out = $id("conn-output");
  if (!r.ok) { out.innerHTML = '<p class="muted">Not authorized or error loading connections.</p>'; return; }
  const data = await r.json();
  const conns = data.connections || [];
  if (!conns.length) { out.innerHTML = '<p class="muted">No active connections.</p>'; return; }

  let html = '<table><thead><tr><th>Transport</th><th>Filters</th><th>Connected</th><th>Lines</th><th></th></tr></thead><tbody>';
  for (const c of conns) {
    const filters = typeof c.filters === "object" ? JSON.stringify(c.filters) : String(c.filters);
    const since = c.connected_at ? new Date(c.connected_at).toLocaleTimeString() : "--";
    html += `<tr>`;
    html += `<td>${c.transport}</td>`;
    html += `<td><code>${filters}</code></td>`;
    html += `<td>${since}</td>`;
    html += `<td>${c.lines_sent ?? "--"}</td>`;
    html += `<td><button class="btn-sm danger" data-conn-del="${c.id}">Disconnect</button></td>`;
    html += `</tr>`;
  }
  html += "</tbody></table>";
  out.innerHTML = html;

  for (const btn of out.querySelectorAll("[data-conn-del]")) {
    btn.addEventListener("click", async () => {
      await fetch(`/api/connections/${btn.dataset.connDel}`, { method: "DELETE", headers: authHeaders(), credentials: "include" });
      loadConnections();
    });
  }
}

// --- Connection dot tap details (mobile) ---
$id("conn-dot").addEventListener("click", () => {
  if (!isMobile) return;
  const state = ws?.readyState === WebSocket.OPEN ? "Connected" : "Disconnected";
  const dur = $id("status-duration").textContent;
  const lines = $id("status-lines").textContent;
  alert(`${state}\nDuration: ${dur}\nReceived: ${lines}`);
});

// --- Init ---
resolveToken();
if (!isMobile) setupDesktopSidebar();
$id("status-filters").textContent = filterSummary();
connect();
