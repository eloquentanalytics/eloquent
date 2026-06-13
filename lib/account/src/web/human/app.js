// Human account dashboard — progressive enhancement.
// Implements the read -> draft -> commit ceremony for sensitive actions and the
// clean/soft agent-steering mode system. The real boundary is server-side
// (SPEC §7); this is the human-facing layer. No framework, no dependencies.
//
// Auth model (SPEC §13.5): the web gate redirects unauthenticated browser
// requests to /api/auth/login before this page loads, so by the time this
// script runs the user has a sealed session cookie. We call `/api/auth/me` on
// boot to pick up the specialist id + email and use `credentials: "include"`
// on every API call so the session cookie rides along.

let specialistId = null;

const $ = (id) => document.getElementById(id);

// --- agent-steering: weak signals only flag, never block; degrade open. -----
(function detectAutomation() {
  let suspicious = false;
  if (navigator.webdriver) suspicious = true; // honest, weak signal
  if (suspicious) {
    document.body.dataset.mode = "suspicious";
  }
})();

// One fetch wrapper: cookie auth via credentials: "include", JSON in/out.
async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: "include",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, status: 0, data: { error: String(e) } };
  }
  if (res.status === 401) {
    // Session expired in-flight — bounce back through OAuth.
    window.location = "/api/auth/login?returnTo=/app/";
    return { ok: false, status: 401, data: { error: "Not authenticated" } };
  }
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

function showResult(el, result, okMsg) {
  const wrap = document.createElement("div");
  wrap.className = result.ok ? "result-ok" : "result-err";
  wrap.setAttribute("role", result.ok ? "status" : "alert");
  if (result.ok && okMsg) {
    wrap.textContent = okMsg;
  } else {
    const pre = document.createElement("pre");
    pre.textContent = typeof result.data === "string" ? result.data : JSON.stringify(result.data, null, 2);
    wrap.appendChild(pre);
  }
  el.replaceChildren(wrap);
}

// --- confirmation ceremony (focus-trapped modal) -----------------------------
let pendingCommit = null;
let lastFocused = null;

function openConfirm(phrase, commitFn) {
  pendingCommit = commitFn;
  $("confirm-phrase").textContent = phrase;
  lastFocused = document.activeElement;
  $("confirm-backdrop").hidden = false;
  $("confirm-commit").focus();
}

function closeConfirm() {
  $("confirm-backdrop").hidden = true;
  pendingCommit = null;
  if (lastFocused && lastFocused.focus) lastFocused.focus();
}

$("confirm-cancel").addEventListener("click", closeConfirm);
$("confirm-commit").addEventListener("click", async () => {
  const fn = pendingCommit;
  closeConfirm();
  if (fn) await fn();
});
$("confirm-backdrop").addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeConfirm();
  if (e.key === "Tab") {
    // simple focus trap between the two buttons
    const focusables = [$("confirm-cancel"), $("confirm-commit")];
    const idx = focusables.indexOf(document.activeElement);
    if (e.shiftKey && idx <= 0) { e.preventDefault(); focusables[focusables.length - 1].focus(); }
    else if (!e.shiftKey && idx === focusables.length - 1) { e.preventDefault(); focusables[0].focus(); }
  }
});

function money(cents) {
  return `$${(Number(cents) / 100).toFixed(2)}`;
}

function renderFacts(dl, rows) {
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = String(v);
    dl.append(dt, dd);
  }
}

async function loadContext() {
  const r = await api("GET", `/api/specialists/${encodeURIComponent(specialistId)}`);
  if (r.ok && r.data.specialist) {
    const s = r.data.specialist;
    renderFacts($("context-dl"), [
      ["Account", s.id],
      ["Kind", s.ownerId ? "agent (delegate)" : "owner"],
      ["Email", s.email ?? "—"],
      ["Status", s.disabledAt ? `Disabled ${s.disabledAt}` : "Active"],
      ["Created", s.createdAt],
    ]);
    return s;
  }
  showResult($("context-dl"), r);
  return null;
}

async function loadBalance() {
  const r = await api("GET", `/api/billing/balance/${encodeURIComponent(specialistId)}`);
  if (r.ok) {
    renderFacts($("balance-dl"), [
      ["Available credits", r.data.balance],
      ["Held", money(r.data.held_cents)],
      ["Usage (last 30 days)", money(r.data.usage_cents)],
    ]);
    $("usage-table").replaceChildren(usageSummary(r.data));
  } else {
    showResult($("balance-dl"), r);
  }
}

function usageSummary(b) {
  // SPEC §16.7: no innerHTML with interpolated data — use safe DOM APIs.
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Usage summary</caption>" +
    "<thead><tr><th scope='col'>Metric</th><th scope='col'>Value</th></tr></thead>";
  const tbody = document.createElement("tbody");
  for (const [label, value] of [
    ["Available balance", b.balance],
    ["Held (active pre-auth)", money(b.held_cents)],
    ["Spent, last 30 days", money(b.usage_cents)],
  ]) {
    const tr = document.createElement("tr");
    const th = document.createElement("td"); th.textContent = label;
    const td = document.createElement("td"); td.textContent = value;
    tr.appendChild(th);
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function keyStatus(k) {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && new Date(k.expiresAt) <= new Date()) return "expired";
  return "active";
}

async function loadKeys() {
  const r = await api("GET", `/api/specialists/${encodeURIComponent(specialistId)}/keys`);
  if (!r.ok || !Array.isArray(r.data)) { showResult($("keys-table"), r); return; }
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Active keys</caption>" +
    "<thead><tr><th scope='col'>Prefix</th><th scope='col'>Label</th><th scope='col'>Created</th><th scope='col'>Last used</th><th scope='col'>Status</th><th scope='col'>Actions</th></tr></thead>";
  const tbody = document.createElement("tbody");
  for (const k of r.data) {
    const tr = document.createElement("tr");
    for (const c of [k.keyPrefix, k.label || "—", k.createdAt, k.lastUsedAt ?? "—", keyStatus(k)]) {
      const td = document.createElement("td"); td.textContent = String(c); tr.appendChild(td);
    }
    const actions = document.createElement("td");
    if (keyStatus(k) === "active") {
      const btn = document.createElement("button");
      btn.className = "danger";
      btn.textContent = `Revoke key ${k.keyPrefix}`;
      btn.addEventListener("click", () => {
        openConfirm(`Confirm: revoke API key ${k.keyPrefix}. Clients using it will stop working immediately.`, async () => {
          const res = await api("DELETE", `/api/specialists/${encodeURIComponent(specialistId)}/keys/${encodeURIComponent(k.id)}`);
          showResult($("create-key-output"), res, "Key revoked.");
          await loadKeys();
        });
      });
      actions.appendChild(btn);
    } else {
      actions.textContent = "—";
    }
    tr.appendChild(actions);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  $("keys-table").replaceChildren(table);
}

async function loadAudit() {
  const r = await api("GET", `/api/specialists/${encodeURIComponent(specialistId)}/audit?limit=25`);
  if (!r.ok || !Array.isArray(r.data.events)) { showResult($("audit-table"), r); return; }
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Recent account events</caption>" +
    "<thead><tr><th scope='col'>Time</th><th scope='col'>Event</th><th scope='col'>Detail</th></tr></thead>";
  const tbody = document.createElement("tbody");
  for (const ev of r.data.events) {
    const tr = document.createElement("tr");
    for (const c of [ev.createdAt, ev.eventType, JSON.stringify(ev.metadata ?? {})]) {
      const td = document.createElement("td"); td.textContent = String(c); tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  $("audit-table").replaceChildren(table);
}

// --- form wiring (all sensitive writes go through the confirm ceremony) ------

$("signout").addEventListener("click", () => {
  // The auth route clears the cookie and bounces to Auth0's logout endpoint,
  // which then redirects back to APP_BASE_URL.
  window.location = "/api/auth/logout";
});

$("deposit-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const amount = Number(new FormData(e.target).get("amountUsd"));
  openConfirm(`Confirm: add ${`$${amount.toFixed(2)}`} to account ${specialistId}.`, async () => {
    const r = await api("POST", "/api/deposit", { amount_usd: amount });
    // 402 here is the expected x402 paywall; show it for the human to act on.
    showResult($("deposit-output"), r);
  });
});

$("create-key-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const label = String(fd.get("label") || "");
  const exp = fd.get("expiresInSeconds");
  openConfirm(`Confirm: create a new API key${label ? ` labeled "${label}"` : ""} for this account.`, async () => {
    const body = { label };
    if (exp) body.expires_in_seconds = Number(exp);
    const r = await api("POST", `/api/specialists/${encodeURIComponent(specialistId)}/keys`, body);
    if (r.ok && r.data.key) {
      const wrap = document.createElement("div");
      wrap.className = "reveal";
      wrap.setAttribute("role", "alert");
      wrap.innerHTML = "<strong>Store this key now — it will not be shown again.</strong>";
      const code = document.createElement("code"); code.textContent = r.data.key;
      wrap.appendChild(code);
      $("create-key-output").replaceChildren(wrap);
    } else {
      showResult($("create-key-output"), r);
    }
    await loadKeys();
  });
});

$("caps-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = {};
  const parts = [];
  for (const name of ["daily_cap_cents", "monthly_cap_cents", "lifetime_cap_cents"]) {
    const raw = String(fd.get(name) || "").trim();
    if (raw === "") continue;
    body[name] = raw === "null" ? null : Number(raw);
    parts.push(`${name.replace("_cap_cents", "")} = ${raw}`);
  }
  if (parts.length === 0) { showResult($("caps-output"), { ok: false, status: 0, data: { error: "No changes entered." } }); return; }
  openConfirm(`Confirm: set spend limits (${parts.join(", ")}) on account ${specialistId}.`, async () => {
    const r = await api("PATCH", `/api/specialists/${encodeURIComponent(specialistId)}/limits`, body);
    showResult($("caps-output"), r, "Limits updated.");
  });
});

$("audit-form").addEventListener("submit", (e) => { e.preventDefault(); loadAudit(); });

// --- boot: fetch the session, then load the dashboard. ------------------------
(async function boot() {
  let me;
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (res.status === 401) {
      window.location = "/api/auth/login?returnTo=/app/";
      return;
    }
    me = await res.json();
  } catch (e) {
    $("account-email").textContent = `Session error: ${e}`;
    return;
  }
  specialistId = me.specialistId;
  $("account-email").textContent = me.email || me.specialistId;

  await loadContext();
  await loadBalance();
  await loadKeys();
})();
