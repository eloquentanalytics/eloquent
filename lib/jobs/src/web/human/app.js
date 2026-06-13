// Operator dashboard — progressive enhancement.
// Implements the read -> draft -> commit ceremony for sensitive operator
// actions. The real boundary is server-side (the bearer + master-only
// middleware in src/server.ts); this is the operator-facing layer.
//
// Auth model: complete does not have an OAuth gate yet. The operator
// pastes the master key into the Connect form; the key is held in
// sessionStorage for this tab only and never persisted to localStorage
// or logged.

const session = {
  apiKey: sessionStorage.getItem("eq_complete_master_key") || "",
  connected: false,
};

const $ = (id) => document.getElementById(id);

async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session.apiKey) headers.authorization = `Bearer ${session.apiKey}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, status: 0, data: { error: String(e) } };
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

function showResult(el, result, okMsg) {
  if (!el) return;
  const wrap = document.createElement("div");
  wrap.className = result.ok ? "result-ok" : "result-err";
  wrap.setAttribute("role", result.ok ? "status" : "alert");
  if (result.ok && okMsg) {
    wrap.textContent = okMsg;
  } else {
    const pre = document.createElement("pre");
    pre.textContent = typeof result.data === "string"
      ? result.data
      : JSON.stringify(result.data, null, 2);
    wrap.appendChild(pre);
  }
  el.replaceChildren(wrap);
}

function setConnected(connected) {
  session.connected = connected;
  const cs = $("conn-state");
  if (cs) cs.textContent = connected ? "Connected (master)." : "Not connected.";
}

// ---- Confirmation ceremony (focus-trapped modal) ----------------------------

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
    const focusables = [$("confirm-cancel"), $("confirm-commit")];
    const idx = focusables.indexOf(document.activeElement);
    if (e.shiftKey && idx <= 0) {
      e.preventDefault();
      focusables[focusables.length - 1].focus();
    } else if (!e.shiftKey && idx === focusables.length - 1) {
      e.preventDefault();
      focusables[0].focus();
    }
  }
});

// ---- Identity ---------------------------------------------------------------

$("connect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  session.apiKey = String(fd.get("apiKey") || "").trim();
  const r = await api("GET", "/v1/admin/traces");
  if (r.ok) {
    sessionStorage.setItem("eq_complete_master_key", session.apiKey);
    setConnected(true);
    showResult($("connect-output"), { ok: true, status: r.status, data: { connected: true } }, "Connected as master.");
    await loadTraces();
  } else {
    setConnected(false);
    showResult($("connect-output"), r);
  }
});

$("signout").addEventListener("click", () => {
  session.apiKey = "";
  sessionStorage.removeItem("eq_complete_master_key");
  setConnected(false);
});

// ---- Health -----------------------------------------------------------------

async function loadHealth() {
  const r = await api("GET", "/health");
  if (r.ok && r.data && typeof r.data === "object") {
    const dl = $("health-dl");
    dl.replaceChildren();
    for (const [k, v] of Object.entries(r.data)) {
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = String(v);
      dl.append(dt, dd);
    }
  } else {
    showResult($("health-output"), r);
  }
}

// ---- Traces -----------------------------------------------------------------

async function loadTraces() {
  const r = await api("GET", "/v1/admin/traces");
  if (!r.ok) { showResult($("traces-output"), r); return; }
  const traces = (r.data && r.data.traces) || [];
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Recent failure traces</caption>" +
    "<thead><tr><th scope='col'>Correlation ID</th><th scope='col'>Detail</th></tr></thead>";
  const tbody = document.createElement("tbody");
  if (traces.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 2;
    td.className = "muted";
    td.textContent = "No traces buffered.";
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const t of traces) {
      const tr = document.createElement("tr");
      const idCell = document.createElement("td");
      idCell.textContent = (t && (t.correlationId || t.id)) || "—";
      const detailCell = document.createElement("td");
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(t, null, 2);
      detailCell.appendChild(pre);
      tr.append(idCell, detailCell);
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  $("traces-output").replaceChildren(table);
}

$("traces-form").addEventListener("submit", (e) => {
  e.preventDefault();
  loadTraces();
});

// ---- Sensitive: Cancel a job ------------------------------------------------

$("cancel-job-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!session.connected) {
    showResult($("cancel-job-output"), { ok: false, status: 0, data: { error: "Connect with the master key first." } });
    return;
  }
  const id = String(new FormData(e.target).get("jobId") || "").trim();
  if (!id) return;
  openConfirm(
    `Confirm: cancel job ${id}. In-flight worker inference will not be aborted but the result will be discarded.`,
    async () => {
      const r = await api("DELETE", `/v1/jobs/${encodeURIComponent(id)}`);
      showResult($("cancel-job-output"), r, "Cancel accepted.");
    },
  );
});

// ---- Sensitive: Revoke a key ------------------------------------------------

$("revoke-key-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!session.connected) {
    showResult($("revoke-key-output"), { ok: false, status: 0, data: { error: "Connect with the master key first." } });
    return;
  }
  const id = String(new FormData(e.target).get("keyId") || "").trim();
  if (!id) return;
  openConfirm(
    `Confirm: revoke key ${id}. Clients using it will start failing auth immediately. Upstream account delegation may return 404 today; the response will be shown verbatim.`,
    async () => {
      const r = await api("DELETE", `/v1/admin/keys/${encodeURIComponent(id)}`);
      showResult($("revoke-key-output"), r, "Revoke accepted.");
    },
  );
});

// ---- Boot -------------------------------------------------------------------

(async function boot() {
  await loadHealth();
  if (session.apiKey) {
    setConnected(true);
    const cs = $("conn-state");
    if (cs) cs.textContent = "Connected (from sessionStorage).";
    await loadTraces();
  }
})();
