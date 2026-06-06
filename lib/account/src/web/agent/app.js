// Agent console — progressive enhancement over the documented account JSON API.
// No framework, no dependencies; the served asset is exactly this source.
// Every function below is a thin wrapper over one endpoint in
// lib/account/spec/SPEC.md §6.
//
// Auth model (SPEC §13.5): two independent paths.
//   1. Session (default for browsers). The web gate redirected the browser
//      through Auth0 before this page loaded, so a sealed `eq_account_session`
//      cookie is already present. We call `/api/auth/me` on boot to learn the
//      caller's specialistId and then run all API calls with
//      `credentials: "include"`.
//   2. API key (for automation). If `/api/auth/me` returns 401 — the gate
//      let us in via Bearer instead of cookie — or if the user explicitly
//      fills in the "Use an API key" form, we use the API-key path:
//      `Authorization: Bearer <key>` on every API call. The key is held in
//      sessionStorage so a tab reload doesn't lose it, but never in
//      localStorage.
//
// The two paths are mutually exclusive: once a mode is picked, the api()
// helper only sends one credential (cookie OR bearer, not both).

const session = {
  mode: null, // "session" | "apikey"
  apiKey: sessionStorage.getItem("eq_api_key") || "",
  specialistId: sessionStorage.getItem("eq_specialist_id") || "",
  isAgentSelf: false, // owner_id set AND key acts for itself -> can't edit own caps
  auditBefore: null,
};

const $ = (id) => document.getElementById(id);

function readonly() {
  return $("readonly-toggle").checked;
}

// One fetch wrapper: picks credential based on session.mode.
async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const init = {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  if (session.mode === "apikey") {
    headers.authorization = `Bearer ${session.apiKey}`;
  } else {
    // session-mode (default) — cookie auth.
    init.credentials = "include";
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    return { ok: false, status: 0, data: { error: String(e) } };
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { ok: res.ok, status: res.status, data, headers: res.headers };
}

function showJson(el, result) {
  const wrap = document.createElement("div");
  wrap.className = result.ok ? "ok" : "alert";
  wrap.setAttribute("role", result.ok ? "status" : "alert");
  const status = document.createElement("p");
  status.className = "muted";
  status.textContent = `HTTP ${result.status}`;
  const pre = document.createElement("pre");
  pre.textContent = typeof result.data === "string" ? result.data : JSON.stringify(result.data, null, 2);
  wrap.replaceChildren(status, pre);
  el.replaceChildren(wrap);
}

function guardWrite(outputEl) {
  if (!session.mode) { showJson(outputEl, { ok: false, status: 0, data: { error: "Sign in first." } }); return false; }
  if (readonly()) {
    showJson(outputEl, { ok: false, status: 0, data: { error: "Read-only mode is on. Disable it to perform write actions." } });
    return false;
  }
  return true;
}

function setConnected(connected, specialist, email) {
  for (const id of ["context", "balance", "keys", "caps", "audit"]) $(id).hidden = !connected;
  $("disconnect").hidden = !connected;
  if (connected) {
    const who = email ? `${email}` : `${specialist?.id ?? session.specialistId}`;
    const kind = specialist?.ownerId ? "agent" : "owner";
    const via = session.mode === "session" ? "Signed in as" : "Connected as";
    $("conn-state").textContent = `${via} ${who} (${kind}).`;
  } else {
    $("conn-state").textContent = "Not connected.";
  }
}

function renderContext(s) {
  const dl = $("context-dl");
  const rows = [
    ["id", s.id],
    ["kind", s.ownerId ? "agent" : "owner"],
    ["ownerId", s.ownerId ?? "—"],
    ["email", s.email ?? "—"],
    ["status", s.disabledAt ? `Disabled ${s.disabledAt}` : "Active"],
    ["createdAt", s.createdAt],
  ];
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = String(v);
    dl.append(dt, dd);
  }
  // Agent-acting-on-self cannot change its own caps (SPEC §6.4).
  session.isAgentSelf = Boolean(s.ownerId) && s.id === session.specialistId;
  $("caps-form").querySelectorAll("input,button").forEach((el) => { el.disabled = session.isAgentSelf; });
  if (session.isAgentSelf) {
    showJson($("caps-output"), { ok: false, status: 0, data: { note: "This key is an agent acting on itself; agents cannot modify their own caps. Only the owner can." } });
  }
}

async function loadBalance() {
  const r = await api("GET", `/api/billing/balance/${encodeURIComponent(session.specialistId)}`);
  if (r.ok) {
    const dl = $("balance-dl");
    const rows = [
      ["Available", r.data.balance],
      ["Available (cents)", r.data.balance_cents],
      ["Held (cents)", r.data.held_cents],
      ["Usage, last 30 days (cents)", r.data.usage_cents],
    ];
    dl.replaceChildren();
    for (const [k, v] of rows) {
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = String(v);
      dl.append(dt, dd);
    }
  } else {
    showJson($("balance-dl"), r);
  }
}

function keyStatus(k) {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && new Date(k.expiresAt) <= new Date()) return "expired";
  return "active";
}

async function loadKeys() {
  const r = await api("GET", `/api/specialists/${encodeURIComponent(session.specialistId)}/keys`);
  if (!r.ok || !Array.isArray(r.data)) { showJson($("keys-table"), r); return; }
  const table = document.createElement("table");
  const caption = document.createElement("caption"); caption.textContent = "API keys";
  table.appendChild(caption);
  table.insertAdjacentHTML("beforeend",
    "<thead><tr><th scope='col'>Prefix</th><th scope='col'>Label</th><th scope='col'>Created</th><th scope='col'>Last used</th><th scope='col'>Expires</th><th scope='col'>Status</th><th scope='col'>Action</th></tr></thead>");
  const tbody = document.createElement("tbody");
  for (const k of r.data) {
    const tr = document.createElement("tr");
    const cells = [k.keyPrefix, k.label || "—", k.createdAt, k.lastUsedAt ?? "—", k.expiresAt ?? "—", keyStatus(k)];
    for (const c of cells) { const td = document.createElement("td"); td.textContent = String(c); tr.appendChild(td); }
    const actionTd = document.createElement("td");
    if (keyStatus(k) === "active") {
      const btn = document.createElement("button");
      btn.className = "danger";
      btn.textContent = `Revoke key ${k.keyPrefix}`;
      btn.setAttribute("data-write", "");
      btn.addEventListener("click", () => revokeKey(k));
      const help = document.createElement("p");
      help.className = "consequence";
      help.textContent = "Immediately invalidates this key; clients still using it will start failing auth.";
      actionTd.append(btn, help);
    } else {
      actionTd.textContent = "—";
    }
    tr.appendChild(actionTd);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  $("keys-table").replaceChildren(table);
}

async function revokeKey(k) {
  if (!guardWrite($("keys-table"))) return;
  if (!confirm(`Revoke key ${k.keyPrefix}? This is immediate and cannot be undone.`)) return;
  const r = await api("DELETE", `/api/specialists/${encodeURIComponent(session.specialistId)}/keys/${encodeURIComponent(k.id)}`);
  showJson($("create-key-output"), r);
  await loadKeys();
}

async function loadDashboard(specialist) {
  setConnected(true, specialist, specialist?.email);
  renderContext(specialist);
  await loadBalance();
  await loadKeys();
}

// ---- wiring -------------------------------------------------------------

// API-key fallback path.
$("connect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  session.mode = "apikey";
  session.apiKey = String(fd.get("apiKey") || "").trim();
  session.specialistId = String(fd.get("specialistId") || "").trim();
  const r = await api("GET", `/api/specialists/${encodeURIComponent(session.specialistId)}`);
  showJson($("connect-output"), r);
  if (r.ok && r.data.specialist) {
    sessionStorage.setItem("eq_api_key", session.apiKey);
    sessionStorage.setItem("eq_specialist_id", session.specialistId);
    await loadDashboard(r.data.specialist);
  } else {
    // Roll back if the key didn't validate.
    session.mode = null;
    setConnected(false);
  }
});

$("disconnect").addEventListener("click", () => {
  // Whether we're in session-mode or apikey-mode, clear local state and let
  // the auth route handle the Auth0 logout redirect if there's a session.
  session.apiKey = "";
  session.specialistId = "";
  session.mode = null;
  sessionStorage.removeItem("eq_api_key");
  sessionStorage.removeItem("eq_specialist_id");
  window.location = "/api/auth/logout";
});

$("deposit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("deposit-output"))) return;
  const amountUsd = Number(new FormData(e.target).get("amountUsd"));
  const r = await api("POST", "/api/deposit", { amount_usd: amountUsd });
  showJson($("deposit-output"), r); // 402 paywall (no X-Payment) is the expected first response
});

$("create-key-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("create-key-output"))) return;
  const fd = new FormData(e.target);
  const body = { label: String(fd.get("label") || "") };
  const exp = fd.get("expiresInSeconds");
  if (exp) body.expires_in_seconds = Number(exp);
  const r = await api("POST", `/api/specialists/${encodeURIComponent(session.specialistId)}/keys`, body);
  if (r.ok && r.data.key) {
    const wrap = document.createElement("div");
    wrap.className = "alert";
    wrap.setAttribute("role", "alert");
    wrap.innerHTML = "<strong>Store this key now — it will not be shown again.</strong>";
    const pre = document.createElement("pre");
    pre.textContent = r.data.key;
    wrap.appendChild(pre);
    $("create-key-output").replaceChildren(wrap);
  } else {
    showJson($("create-key-output"), r);
  }
  await loadKeys();
});

$("caps-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("caps-output"))) return;
  const fd = new FormData(e.target);
  const body = {};
  for (const name of ["daily_cap_cents", "monthly_cap_cents", "lifetime_cap_cents"]) {
    const raw = String(fd.get(name) || "").trim();
    if (raw === "") continue;            // omit -> unchanged
    body[name] = raw === "null" ? null : Number(raw);
  }
  const r = await api("PATCH", `/api/specialists/${encodeURIComponent(session.specialistId)}/limits`, body);
  showJson($("caps-output"), r);
});

async function loadAudit(reset) {
  if (reset) session.auditBefore = null;
  const params = new URLSearchParams({ limit: "25" });
  if (session.auditBefore) params.set("before", session.auditBefore);
  const r = await api("GET", `/api/specialists/${encodeURIComponent(session.specialistId)}/audit?${params}`);
  if (!r.ok || !Array.isArray(r.data.events)) { showJson($("audit-table"), r); return; }
  const table = document.createElement("table");
  const caption = document.createElement("caption"); caption.textContent = "Audit log";
  table.appendChild(caption);
  table.insertAdjacentHTML("beforeend",
    "<thead><tr><th scope='col'>Time</th><th scope='col'>Event</th><th scope='col'>Actor</th><th scope='col'>Target</th><th scope='col'>Metadata</th></tr></thead>");
  const tbody = document.createElement("tbody");
  for (const ev of r.data.events) {
    const tr = document.createElement("tr");
    const cells = [ev.createdAt, ev.eventType, ev.actorSpecialistId ?? "—", ev.targetSpecialistId ?? "—", JSON.stringify(ev.metadata ?? {})];
    for (const c of cells) { const td = document.createElement("td"); td.textContent = String(c); tr.appendChild(td); }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  $("audit-table").replaceChildren(table);
  session.auditBefore = r.data.next_before;
  $("audit-more").hidden = !r.data.next_before;
}

$("audit-form").addEventListener("submit", (e) => { e.preventDefault(); loadAudit(true); });
$("audit-more").addEventListener("click", () => loadAudit(false));

// ---- boot ---------------------------------------------------------------
//
// Session-first: try /api/auth/me. If 200 we're in session-mode; load the
// dashboard. If 401, surface the Connect form so the user can either Sign in
// (Auth0) or fall back to API-key mode for automation.
(async function boot() {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (res.ok) {
      const me = await res.json();
      session.mode = "session";
      session.specialistId = me.specialistId;
      // Pull the specialist row so the rest of the UI has the same shape it
      // gets in API-key mode.
      const r = await api("GET", `/api/specialists/${encodeURIComponent(session.specialistId)}`);
      if (r.ok && r.data.specialist) {
        await loadDashboard({ ...r.data.specialist, email: r.data.specialist.email ?? me.email });
        return;
      }
      showJson($("connect-output"), r);
      return;
    }
  } catch {
    // fall through to API-key form
  }

  // Restore a prior in-memory API key session (same tab) so a reload stays
  // operable when the user was running in API-key mode.
  if (session.apiKey && session.specialistId) {
    session.mode = "apikey";
    $("connect-form").querySelector("[name=apiKey]").value = session.apiKey;
    $("connect-form").querySelector("[name=specialistId]").value = session.specialistId;
    const r = await api("GET", `/api/specialists/${encodeURIComponent(session.specialistId)}`);
    if (r.ok && r.data.specialist) {
      await loadDashboard(r.data.specialist);
    } else {
      session.mode = null;
    }
  }
})();
