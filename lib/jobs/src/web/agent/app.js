// Agent console — progressive enhancement over the documented complete JSON API.
// No framework, no dependencies; the served asset is exactly this source.
// Every function below is a thin wrapper over one endpoint in
// lib/complete/spec/SPEC.md §5.
//
// Auth model: complete only has bearer (no Auth0 yet, per web-agent.md §1.2).
// The key is held in sessionStorage under "eq_complete_api_key" so a tab
// reload doesn't lose it; never localStorage, never logged, never re-rendered
// to the DOM after entry.

const session = {
  apiKey: sessionStorage.getItem("eq_complete_api_key") || "",
  specialistId: sessionStorage.getItem("eq_complete_specialist_id") || "",
  connected: false,
};

const $ = (id) => document.getElementById(id);

function readonly() {
  const t = $("readonly-toggle");
  return t ? t.checked : true;
}

async function api(method, path, body, extraHeaders) {
  const headers = { ...(extraHeaders || {}) };
  if (session.apiKey) headers.authorization = `Bearer ${session.apiKey}`;
  if (body !== undefined) headers["content-type"] = "application/json";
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

function showJson(el, result) {
  if (!el) return;
  const wrap = document.createElement("div");
  wrap.className = result.ok ? "ok" : "alert";
  wrap.setAttribute("role", result.ok ? "status" : "alert");
  const status = document.createElement("p");
  status.className = "muted";
  status.textContent = `HTTP ${result.status}`;
  const pre = document.createElement("pre");
  pre.textContent = typeof result.data === "string"
    ? result.data
    : JSON.stringify(result.data, null, 2);
  wrap.replaceChildren(status, pre);
  el.replaceChildren(wrap);
}

function guardWrite(outputEl) {
  if (!session.connected) {
    showJson(outputEl, { ok: false, status: 0, data: { error: "Connect with an API key first." } });
    return false;
  }
  if (readonly()) {
    showJson(outputEl, { ok: false, status: 0, data: { error: "Read-only mode is on. Disable it to perform write actions." } });
    return false;
  }
  return true;
}

function setConnected(connected) {
  for (const id of ["context"]) {
    const el = $(id);
    if (el) el.hidden = !connected;
  }
  const disc = $("disconnect");
  if (disc) disc.hidden = !connected;
  const cs = $("conn-state");
  if (cs) {
    cs.textContent = connected
      ? `Connected as ${session.specialistId}.`
      : "Not connected.";
  }
  session.connected = connected;
}

function renderContext() {
  const dl = $("context-dl");
  if (!dl) return;
  const rows = [
    ["specialist_id", session.specialistId],
    ["kind", "unknown (kind discriminator TBD; SPEC §4.2)"],
    ["pending queue depth", "— (endpoint TBD)"],
    ["in_progress queue depth", "— (endpoint TBD)"],
  ];
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = String(v);
    dl.append(dt, dd);
  }
}

// ---- Identity -----------------------------------------------------------

$("connect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  session.apiKey = String(fd.get("apiKey") || "").trim();
  session.specialistId = String(fd.get("specialistId") || "").trim();
  // Probe a known-invalid job id; a 404 confirms the key was accepted.
  const probeId = "00000000-0000-0000-0000-000000000000";
  const r = await api("GET", `/v1/jobs/${probeId}`);
  if (r.status === 404) {
    sessionStorage.setItem("eq_complete_api_key", session.apiKey);
    sessionStorage.setItem("eq_complete_specialist_id", session.specialistId);
    setConnected(true);
    renderContext();
    showJson($("connect-output"), { ok: true, status: 200, data: { connected: true, probe_status: 404 } });
  } else {
    setConnected(false);
    showJson($("connect-output"), r);
  }
});

$("disconnect").addEventListener("click", () => {
  session.apiKey = "";
  session.specialistId = "";
  sessionStorage.removeItem("eq_complete_api_key");
  sessionStorage.removeItem("eq_complete_specialist_id");
  setConnected(false);
});

// ---- Submit a chat completion -------------------------------------------

$("submit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("submit-output"))) return;
  const fd = new FormData(e.target);
  let messages;
  try {
    messages = JSON.parse(String(fd.get("messages") || "[]"));
  } catch (err) {
    showJson($("submit-output"), { ok: false, status: 0, data: { error: `Invalid messages JSON: ${err.message}` } });
    return;
  }
  const body = {
    specialist_id: String(fd.get("specialist_id") || "").trim(),
    model: String(fd.get("model") || "").trim(),
    messages,
  };
  const idem = String(fd.get("idempotency_key") || "").trim();
  const r = await api("POST", "/v1/chat/completions", body, idem ? { "idempotency-key": idem } : undefined);
  showJson($("submit-output"), r);
});

// ---- Inspect / fetch result / cancel ------------------------------------

function readJobId() {
  return String(new FormData($("inspect-form")).get("jobId") || "").trim();
}

$("inspect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = readJobId();
  if (!id) return;
  const r = await api("GET", `/v1/jobs/${encodeURIComponent(id)}`);
  showJson($("jobs-output"), r);
});

$("fetch-result-btn").addEventListener("click", async () => {
  const id = readJobId();
  if (!id) return;
  const r = await api("GET", `/v1/jobs/${encodeURIComponent(id)}/result`);
  showJson($("jobs-output"), r);
});

$("cancel-btn").addEventListener("click", async () => {
  if (!guardWrite($("jobs-output"))) return;
  const id = readJobId();
  if (!id) return;
  const r = await api("DELETE", `/v1/jobs/${encodeURIComponent(id)}`);
  showJson($("jobs-output"), r);
});

// ---- Worker controls ----------------------------------------------------

$("next-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("next-output"))) return;
  const r = await api("POST", "/v1/jobs/next", {});
  showJson($("next-output"), r);
});

$("heartbeat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("heartbeat-output"))) return;
  const id = String(new FormData(e.target).get("jobId") || "").trim();
  if (!id) return;
  const r = await api("POST", `/v1/jobs/${encodeURIComponent(id)}/heartbeat`, {});
  showJson($("heartbeat-output"), r);
});

$("deliver-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("deliver-output"))) return;
  const fd = new FormData(e.target);
  const id = String(fd.get("jobId") || "").trim();
  let result;
  try {
    result = JSON.parse(String(fd.get("result") || "{}"));
  } catch (err) {
    showJson($("deliver-output"), { ok: false, status: 0, data: { error: `Invalid result JSON: ${err.message}` } });
    return;
  }
  const r = await api("POST", `/v1/jobs/${encodeURIComponent(id)}/result`, { result });
  showJson($("deliver-output"), r);
});

$("release-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("release-output"))) return;
  const fd = new FormData(e.target);
  const id = String(fd.get("jobId") || "").trim();
  const reason = String(fd.get("reason") || "").trim();
  const r = await api("POST", `/v1/jobs/${encodeURIComponent(id)}/release`, { reason });
  showJson($("release-output"), r);
});

// ---- API keys -----------------------------------------------------------

$("keys-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await api("GET", "/v1/admin/keys");
  showJson($("keys-table"), r);
});

$("create-key-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("create-key-output"))) return;
  const fd = new FormData(e.target);
  const body = { label: String(fd.get("label") || "") };
  const r = await api("POST", "/v1/admin/keys", body);
  if (r.ok && r.data && r.data.key) {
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
});

// ---- Boot ---------------------------------------------------------------

(function boot() {
  if (session.apiKey && session.specialistId) {
    setConnected(true);
    renderContext();
    const cs = $("conn-state");
    if (cs) cs.textContent = `Connected as ${session.specialistId} (from sessionStorage).`;
  }
})();
