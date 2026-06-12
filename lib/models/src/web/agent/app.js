/**
 * Agent console JavaScript for the models service.
 *
 * Plain ESM, zero dependencies. Calls the models API via fetch.
 * Two auth modes: session cookie (default) or Bearer token.
 */

const $ = (id) => document.getElementById(id);

const session = {
  mode: null,
  apiKey: sessionStorage.getItem("eq_models_api_key") || "",
};

async function api(method, path) {
  const headers = {};
  const init = { method, headers };
  if (session.mode === "apikey") {
    headers.authorization = `Bearer ${session.apiKey}`;
  } else {
    init.credentials = "include";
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

function showTable(el, columns, rows) {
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
      td.textContent = col.fmt ? col.fmt(row[col.key]) : String(row[col.key] ?? "—");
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

function fmtCost(v) {
  if (v == null) return "—";
  return `$${(v * 1_000_000).toFixed(2)}/M`;
}

function fmtCtx(v) {
  if (v == null) return "—";
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : `${(v / 1_000).toFixed(0)}k`;
}

// --- Auth bootstrap ---
async function bootstrap() {
  const r = await api("GET", "/api/auth/me");
  const statusEl = $("auth-status");
  if (r.ok && r.data) {
    session.mode = "session";
    const span = document.createElement("span");
    span.className = "status status-ok";
    span.textContent = `Signed in as ${r.data.email || r.data.specialistId}`;
    statusEl.replaceChildren(span);
  } else if (session.apiKey) {
    session.mode = "apikey";
    statusEl.innerHTML = `<span class="status status-ok">Connected via API key</span>`;
  } else {
    $("apikey-form").hidden = false;
    statusEl.innerHTML = `<span class="status status-err">Not authenticated</span> <a href="/api/auth/login">Sign in via Auth0</a>`;
  }
}

$("apikey-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const key = new FormData(e.target).get("apikey");
  if (!key) return;
  session.apiKey = key;
  session.mode = "apikey";
  sessionStorage.setItem("eq_models_api_key", key);
  $("apikey-form").hidden = true;
  $("auth-status").innerHTML = `<span class="status status-ok">Connected via API key</span>`;
});

// --- Browse models ---
$("browse-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const params = new URLSearchParams();
  for (const [k, v] of fd.entries()) {
    if (v) params.set(k, v);
  }
  const r = await api("GET", `/api/models?${params}`);
  if (!r.ok) { showJson($("browse-output"), r); return; }

  showTable($("browse-output"), [
    { key: "id", label: "ID" },
    { key: "publisher_id", label: "Publisher" },
    { key: "display_name", label: "Name" },
    { key: "quality_tier_id", label: "Quality" },
    { key: "primary_usecase_id", label: "Usecase" },
    { key: "context_window_tokens", label: "Context", fmt: fmtCtx },
    { key: "input_cost_per_token", label: "Input $/M", fmt: fmtCost },
    { key: "output_cost_per_token", label: "Output $/M", fmt: fmtCost },
    { key: "tags", label: "Tags" },
  ], r.data.models);
});

// --- Model detail ---
$("detail-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = new FormData(e.target).get("id");
  if (!id) return;
  const r = await api("GET", `/api/models/${encodeURIComponent(id)}`);
  if (!r.ok) { showJson($("detail-output"), r); return; }

  const m = r.data;
  const dl = document.createElement("dl");
  const fields = [
    ["ID", m.id], ["Publisher", m.publisher_id], ["Family", m.model_family_id],
    ["Name", m.display_name], ["Canonical", m.canonical_snapshot_name],
    ["Tools", m.supports_tools], ["Reasoning", m.supports_reasoning], ["Search", m.supports_web_search],
    ["Context", fmtCtx(m.context_window_tokens)], ["Max output", fmtCtx(m.max_output_tokens)],
    ["Input cost", fmtCost(m.input_cost_per_token)], ["Output cost", fmtCost(m.output_cost_per_token)],
    ["Latency", m.median_latency_ms ? `${m.median_latency_ms}ms` : "—"],
    ["Intelligence", m.reference_intelligence_score ?? "—"],
    ["Usecase", m.primary_usecase_id], ["Quality", m.quality_tier_id],
    ["License", m.license_id], ["Tags", m.tags ?? "—"],
    ["Released", m.released_at ?? "—"], ["Architecture", m.architecture_group_id ?? "—"],
  ];
  for (const [label, value] of fields) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  $("detail-output").replaceChildren(dl);
});

// --- Presets ---
async function loadPresets() {
  const r = await api("GET", "/api/presets");
  const sel = $("preset-select");
  if (!r.ok || !r.data?.groups) {
    sel.innerHTML = '<option value="">unavailable</option>';
    return;
  }
  sel.innerHTML = "";
  for (const [name, group] of Object.entries(r.data.groups)) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = `${name} (${group.model_count}) — ${group.description}`;
    sel.appendChild(opt);
  }
}

$("preset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = new FormData(e.target).get("preset");
  if (!name) return;
  const r = await api("GET", `/api/presets/${encodeURIComponent(name)}`);
  if (!r.ok) { showJson($("preset-output"), r); return; }

  const header = document.createElement("p");
  header.className = "muted";
  header.textContent = `Preset "${r.data.preset}": ${r.data.description} (${r.data.model_count} models)`;

  showTable($("preset-output"), [
    { key: "id", label: "ID" },
    { key: "alias", label: "Alias" },
    { key: "publisher", label: "Publisher" },
    { key: "tags", label: "Tags" },
  ], r.data.models);

  $("preset-output").prepend(header);
});

// --- Worker routing ---
$("worker-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = new FormData(e.target).get("id");
  if (!id) return;
  const r = await api("GET", `/api/models/${encodeURIComponent(id)}/workers`);
  if (!r.ok) { showJson($("worker-output"), r); return; }

  showTable($("worker-output"), [
    { key: "id", label: "Worker ID" },
    { key: "name", label: "Name" },
    { key: "provider", label: "Provider" },
    { key: "capacity", label: "Capacity" },
    { key: "status", label: "Status" },
  ], r.data.workers);
});

// --- Init ---
bootstrap();
loadPresets();
