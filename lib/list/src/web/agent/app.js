// Agent console — progressive enhancement over the documented list JSON API.
// No framework, no dependencies; the served asset is exactly this source.
// Every function below is a thin wrapper over one endpoint in
// lib/list/spec/SPEC.md §9.
//
// Auth model (SPEC §8): API key only in v1.
//   The user pastes an `eqk-…` master key into the Connect form. We stash it
//   in localStorage under `list_api_key` and send it as `Authorization: Bearer
//   <key>` on every API call. There is no `/api/auth/login` and no
//   `/api/auth/me` on list — sign-in flows aren't wired here yet, so we do
//   not probe for them on boot.

const STORAGE_KEY = "list_api_key";

const state = {
  apiKey: localStorage.getItem(STORAGE_KEY) || "",
  connected: false,
  lists: [],
  selectedSlug: null,
  selectedList: null,        // GET /api/list/:slug response
  selectedPrompts: null,     // GET /api/list/:slug/prompts response (active set)
  selectedRuns: [],          // GET /api/list/:slug/runs
};

const $ = (id) => document.getElementById(id);

function readonly() {
  return $("readonly-toggle").checked;
}

// ---- HTTP ---------------------------------------------------------------

async function api(method, path, body) {
  const headers = { authorization: `Bearer ${state.apiKey}` };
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
  try { data = JSON.parse(text); } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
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

function showOk(el, msg) {
  const wrap = document.createElement("div");
  wrap.className = "ok";
  wrap.setAttribute("role", "status");
  wrap.textContent = msg;
  el.replaceChildren(wrap);
}

function guardWrite(outputEl) {
  if (!state.connected) {
    showJson(outputEl, { ok: false, status: 0, data: { error: "Connect with an API key first." } });
    return false;
  }
  if (readonly()) {
    showJson(outputEl, { ok: false, status: 0, data: { error: "Read-only mode is on. Uncheck it at the top to perform write actions." } });
    return false;
  }
  return true;
}

function applyReadonlyToButtons() {
  const writeButtons = document.querySelectorAll("[data-write]");
  const off = readonly();
  for (const btn of writeButtons) {
    btn.disabled = off || !state.connected;
    btn.title = off ? "Disabled while read-only mode is on" : "";
  }
}

// ---- Connect ------------------------------------------------------------

function setConnected(connected) {
  state.connected = connected;
  for (const id of ["lists", "selected", "runs"]) {
    const el = $(id);
    if (id === "lists") el.hidden = !connected;
    if (id === "selected") el.hidden = !connected || !state.selectedSlug;
    if (id === "runs") el.hidden = !connected || !state.selectedSlug;
  }
  $("disconnect").hidden = !connected;
  $("conn-state").textContent = connected
    ? `Connected with API key ${state.apiKey.slice(0, 8)}…`
    : "Not connected.";
  applyReadonlyToButtons();
}

async function connect(apiKey) {
  state.apiKey = apiKey;
  const r = await api("GET", "/api/list?limit=50");
  if (r.ok) {
    localStorage.setItem(STORAGE_KEY, apiKey);
    state.lists = Array.isArray(r.data?.lists) ? r.data.lists : (Array.isArray(r.data) ? r.data : []);
    setConnected(true);
    showOk($("connect-output"), `Connected. Loaded ${state.lists.length} list(s).`);
    renderLists();
  } else {
    state.apiKey = "";
    setConnected(false);
    showJson($("connect-output"), r);
  }
}

$("connect-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const key = String(fd.get("apiKey") || "").trim();
  if (!key) return;
  await connect(key);
});

$("disconnect").addEventListener("click", () => {
  state.apiKey = "";
  state.connected = false;
  state.selectedSlug = null;
  state.selectedList = null;
  state.lists = [];
  localStorage.removeItem(STORAGE_KEY);
  setConnected(false);
  $("connect-form").reset();
  showOk($("connect-output"), "Disconnected. API key cleared from this browser.");
});

$("readonly-toggle").addEventListener("change", applyReadonlyToButtons);

// ---- Lists --------------------------------------------------------------

async function loadLists() {
  const r = await api("GET", "/api/list?limit=100");
  if (!r.ok) { showJson($("lists-table"), r); return; }
  state.lists = Array.isArray(r.data?.lists) ? r.data.lists : (Array.isArray(r.data) ? r.data : []);
  renderLists();
}

function renderLists() {
  const out = $("lists-table");
  if (state.lists.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No lists yet. Create one below.";
    out.replaceChildren(p);
    return;
  }
  const table = document.createElement("table");
  const caption = document.createElement("caption");
  caption.textContent = "All lists";
  table.appendChild(caption);
  table.insertAdjacentHTML("beforeend",
    "<thead><tr><th scope='col'>Slug</th><th scope='col'>Title</th><th scope='col'>Confirmed</th><th scope='col'>Pending</th><th scope='col'>Last refreshed</th><th scope='col'>Total cost (USD)</th></tr></thead>");
  const tbody = document.createElement("tbody");
  for (const l of state.lists) {
    const tr = document.createElement("tr");
    tr.className = "clickable";
    if (l.slug === state.selectedSlug) tr.classList.add("selected");
    const cells = [
      l.slug,
      l.title ?? "—",
      String(l.confirmed_count ?? l.item_count ?? 0),
      String(l.pending_count ?? 0),
      l.last_refreshed_at ?? "—",
      l.total_cost_usd != null ? Number(l.total_cost_usd).toFixed(2) : "0.00",
    ];
    for (const c of cells) {
      const td = document.createElement("td");
      td.textContent = String(c);
      tr.appendChild(td);
    }
    tr.addEventListener("click", () => selectList(l.slug));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  out.replaceChildren(table);
}

$("refresh-lists").addEventListener("click", loadLists);

$("create-list-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!guardWrite($("create-list-output"))) return;
  const fd = new FormData(e.target);
  const body = {
    slug: String(fd.get("slug") || "").trim(),
    title: String(fd.get("title") || "").trim(),
    definition: String(fd.get("definition") || "").trim(),
    discovery: String(fd.get("discovery") || "").trim(),
    dedup: String(fd.get("dedup") || "").trim(),
    removal: String(fd.get("removal") || "").trim(),
  };
  const r = await api("POST", "/api/list", body);
  showJson($("create-list-output"), r);
  if (r.ok) {
    e.target.reset();
    await loadLists();
    await selectList(body.slug);
  }
});

// ---- Selected list ------------------------------------------------------

async function selectList(slug) {
  state.selectedSlug = slug;
  $("selected-slug").textContent = slug;
  $("selected").hidden = false;
  $("runs").hidden = false;
  renderLists(); // refresh the highlight
  await Promise.all([loadSelectedList(), loadPrompts(), loadPending(), loadRuns()]);
  // confirmed loads after the selected-list metadata so the dl is populated first
  await loadConfirmed();
}

async function loadSelectedList() {
  const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}?status=all&limit=1`);
  if (!r.ok) { showJson($("selected-dl"), r); return; }
  state.selectedList = r.data;
  const dl = $("selected-dl");
  const rows = [
    ["slug", r.data.slug],
    ["title", r.data.title ?? "—"],
    ["confirmed", String(r.data.item_count ?? 0)],
    ["pending", String(r.data.pending_count ?? 0)],
    ["last_refreshed_at", r.data.last_refreshed_at ?? "—"],
    ["next_refresh_at", r.data.next_refresh_at ?? "—"],
    ["refresh_interval_hours", r.data.refresh_interval_hours ?? "manual only"],
    ["total_cost_usd", r.data.total_cost_usd != null ? Number(r.data.total_cost_usd).toFixed(2) : "0.00"],
  ];
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = String(v);
    dl.append(dt, dd);
  }
}

async function loadConfirmed() {
  const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}?status=confirmed&limit=100`);
  if (!r.ok) { showJson($("confirmed-table"), r); return; }
  renderItems($("confirmed-table"), r.data.items ?? [], "Confirmed items", /*pending*/ false);
}

async function loadPending() {
  const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}?status=pending&limit=100`);
  if (!r.ok) { showJson($("pending-table"), r); return; }
  renderItems($("pending-table"), r.data.items ?? [], "Pending review", /*pending*/ true);
}

function renderItems(out, items, captionText, pending) {
  if (items.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = pending ? "No pending candidates right now." : "No confirmed items yet. Try Check again to discover some.";
    out.replaceChildren(p);
    return;
  }
  const table = document.createElement("table");
  const cap = document.createElement("caption");
  cap.textContent = captionText;
  table.appendChild(cap);
  const head = pending
    ? "<thead><tr><th scope='col'>Label</th><th scope='col'>Discovered by</th><th scope='col'>Source</th><th scope='col'>Judge votes</th><th scope='col'>Action</th></tr></thead>"
    : "<thead><tr><th scope='col'>Label</th><th scope='col'>Discovered by</th><th scope='col'>Source</th><th scope='col'>Judge votes</th><th scope='col'>Confirmed at</th></tr></thead>";
  table.insertAdjacentHTML("beforeend", head);
  const tbody = document.createElement("tbody");
  for (const it of items) {
    const tr = document.createElement("tr");
    const prov = it.provenance ?? {};
    const votes = prov.judge_votes ?? {};
    const voteStr = votes.yes != null
      ? `${votes.yes}/${(votes.yes ?? 0) + (votes.no ?? 0)} yes${votes.models ? ` (${votes.models.join(", ")})` : ""}`
      : "—";
    const cells = [
      it.label ?? "—",
      prov.discovered_by ?? prov.discovered_by_model ?? "—",
      prov.source_url
        ? `<a href="${prov.source_url}" rel="noopener">${prov.source_url}</a>`
        : "—",
      voteStr,
    ];
    for (let i = 0; i < cells.length; i++) {
      const td = document.createElement("td");
      if (i === 2 && prov.source_url) td.innerHTML = cells[i];
      else td.textContent = String(cells[i]);
      tr.appendChild(td);
    }
    const last = document.createElement("td");
    if (pending) {
      const accept = document.createElement("button");
      accept.textContent = "Accept";
      accept.setAttribute("data-write", "");
      accept.addEventListener("click", () => decide(it.id, "accept"));
      const reject = document.createElement("button");
      reject.textContent = "Reject";
      reject.className = "danger";
      reject.setAttribute("data-write", "");
      reject.addEventListener("click", () => decide(it.id, "reject"));
      last.append(accept, document.createTextNode(" "), reject);
    } else {
      last.textContent = it.confirmed_at ?? "—";
    }
    tr.appendChild(last);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  out.replaceChildren(table);
  applyReadonlyToButtons();
}

async function decide(itemId, decision) {
  const outEl = $("selected-action-output");
  if (!guardWrite(outEl)) return;
  const reason = decision === "reject"
    ? (prompt("Reason for rejection (optional, becomes a negative few-shot example):") || "")
    : (prompt("Reason for accepting (optional, becomes a positive few-shot example):") || "");
  const r = await api("POST", `/api/list/${encodeURIComponent(state.selectedSlug)}/items/${encodeURIComponent(itemId)}/decision`, { decision, reason });
  showJson(outEl, r);
  if (r.ok) {
    await Promise.all([loadConfirmed(), loadPending(), loadSelectedList()]);
  }
}

// ---- Prompts ------------------------------------------------------------

const PROMPT_KINDS = ["definition", "discovery", "dedup", "removal"];

async function loadPrompts() {
  const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}/prompts`);
  if (!r.ok) { showJson($("prompts-block"), r); return; }
  // Pull the active (most recent) revision per kind. The spec returns newest
  // first grouped by kind; tolerate either shape.
  const active = {};
  const grouped = r.data?.prompts ?? r.data ?? {};
  for (const k of PROMPT_KINDS) {
    const list = grouped[k];
    if (Array.isArray(list) && list.length > 0) active[k] = list[0]?.prompt ?? "";
    else if (typeof grouped[k] === "string") active[k] = grouped[k];
    else active[k] = "";
  }
  state.selectedPrompts = active;
  renderPrompts(active);
}

function renderPrompts(active) {
  const block = $("prompts-block");
  block.replaceChildren();
  for (const kind of PROMPT_KINDS) {
    const row = document.createElement("div");
    row.className = "prompt-row";
    const kindLabel = document.createElement("div");
    kindLabel.className = "kind";
    kindLabel.textContent = kind;
    const text = document.createElement("div");
    text.className = "prompt-text";
    text.id = `prompt-text-${kind}`;
    text.textContent = active[kind] || "(empty)";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "secondary";
    editBtn.textContent = "Edit";
    editBtn.setAttribute("data-write", "");
    editBtn.addEventListener("click", () => editPrompt(kind));
    row.append(kindLabel, text, editBtn);
    block.appendChild(row);
  }
  applyReadonlyToButtons();
}

async function editPrompt(kind) {
  const outEl = $("prompts-output");
  if (!guardWrite(outEl)) return;
  const current = state.selectedPrompts?.[kind] ?? "";
  const next = prompt(`New ${kind} prompt (cancel to abort):`, current);
  if (next == null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === current) {
    showOk(outEl, "No change.");
    return;
  }
  const body = { [kind]: trimmed };
  const r = await api("PATCH", `/api/list/${encodeURIComponent(state.selectedSlug)}/prompts`, body);
  showJson(outEl, r);
  if (r.ok) await loadPrompts();
}

// ---- Selected list actions ----------------------------------------------

$("refresh-list-btn").addEventListener("click", async () => {
  const outEl = $("selected-action-output");
  if (!guardWrite(outEl)) return;
  if (!confirm(`Check again on ${state.selectedSlug}? This will spend tokens (typically $0.10–$2.00, capped at $5.00 per run).`)) return;
  const r = await api("POST", `/api/list/${encodeURIComponent(state.selectedSlug)}/refresh`, { sync: false, include_removal_sweep: true });
  showJson(outEl, r);
  if (r.ok) {
    await loadRuns();
    await loadSelectedList();
  }
});

$("delete-list-btn").addEventListener("click", async () => {
  const outEl = $("selected-action-output");
  if (!guardWrite(outEl)) return;
  if (!confirm(`Hard-delete the list ${state.selectedSlug}? This removes the list and every item, candidate, run, prompt revision, and feedback row attached to it. Not reversible.`)) return;
  const r = await api("DELETE", `/api/list/${encodeURIComponent(state.selectedSlug)}`);
  showJson(outEl, r);
  if (r.ok) {
    state.selectedSlug = null;
    state.selectedList = null;
    $("selected").hidden = true;
    $("runs").hidden = true;
    await loadLists();
  }
});

// ---- Runs ---------------------------------------------------------------

async function loadRuns() {
  const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}/runs?limit=20`);
  if (!r.ok) { showJson($("runs-list"), r); return; }
  state.selectedRuns = r.data?.runs ?? [];
  renderRuns();
}

function renderRuns() {
  const out = $("runs-list");
  if (state.selectedRuns.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No runs yet. Trigger one with Check again.";
    out.replaceChildren(p);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const run of state.selectedRuns) {
    const det = document.createElement("details");
    det.className = "run";
    const sum = document.createElement("summary");
    const completed = run.completed_at ?? "(in flight)";
    sum.textContent = `${run.started_at} · ${run.trigger ?? "manual"} · discovered ${run.discovered ?? 0}, deduped ${run.deduped ?? 0}, accepted ${run.judged_accepted ?? 0}, pending ${run.judged_pending ?? 0}, rejected ${run.judged_rejected ?? 0}, removed ${run.removed ?? 0} · $${Number(run.cost_usd ?? 0).toFixed(2)} · completed ${completed}`;
    det.appendChild(sum);
    const body = document.createElement("div");
    body.className = "muted";
    body.textContent = "Loading…";
    det.appendChild(body);
    det.addEventListener("toggle", async () => {
      if (!det.open || body.dataset.loaded) return;
      const r = await api("GET", `/api/list/${encodeURIComponent(state.selectedSlug)}/runs/${encodeURIComponent(run.id)}`);
      if (!r.ok) { showJson(body, r); body.dataset.loaded = "1"; return; }
      renderRunDetail(body, r.data);
      body.dataset.loaded = "1";
    });
    frag.appendChild(det);
  }
  out.replaceChildren(frag);
}

function renderRunDetail(container, run) {
  const candidates = run.candidates ?? [];
  if (candidates.length === 0) {
    container.textContent = "No candidates recorded on this run.";
    return;
  }
  const table = document.createElement("table");
  const cap = document.createElement("caption");
  cap.textContent = `Run ${run.id} — per-candidate breakdown`;
  table.appendChild(cap);
  table.insertAdjacentHTML("beforeend",
    "<thead><tr><th scope='col'>Candidate</th><th scope='col'>Dedup</th><th scope='col'>Judge</th><th scope='col'>Votes</th></tr></thead>");
  const tbody = document.createElement("tbody");
  for (const c of candidates) {
    const tr = document.createElement("tr");
    const labelTd = document.createElement("td");
    labelTd.textContent = c.label ?? "—";
    const dedupTd = document.createElement("td");
    dedupTd.textContent = `${c.dedup_decision ?? "—"}${c.dedup_matched_item_id ? ` → ${c.dedup_matched_item_id.slice(0, 8)}…` : ""}`;
    const judgeTd = document.createElement("td");
    judgeTd.textContent = `${c.judge_decision ?? "—"} (yes=${c.judge_yes_count ?? 0}, no=${c.judge_no_count ?? 0}, avgconf=${c.judge_avg_confidence != null ? Number(c.judge_avg_confidence).toFixed(2) : "—"})`;
    const votesTd = document.createElement("td");
    const votes = c.votes ?? [];
    if (votes.length === 0) {
      votesTd.textContent = "—";
    } else {
      const list = document.createElement("ul");
      list.style.margin = "0";
      list.style.paddingLeft = "1rem";
      for (const v of votes) {
        const li = document.createElement("li");
        li.textContent = `${v.model}: ${v.verdict} (conf ${Number(v.confidence ?? 0).toFixed(2)})${v.reasoning ? ` — ${v.reasoning}` : ""}`;
        list.appendChild(li);
      }
      votesTd.appendChild(list);
    }
    tr.append(labelTd, dedupTd, judgeTd, votesTd);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.replaceChildren(table);
}

$("refresh-runs").addEventListener("click", loadRuns);

// ---- Boot ---------------------------------------------------------------

(async function boot() {
  applyReadonlyToButtons();
  if (state.apiKey) {
    // Auto-reconnect with the stored key. If it's stale the call surfaces the
    // 401 in the Connect output and the user can re-paste.
    $("connect-form").querySelector("[name=apiKey]").value = state.apiKey;
    await connect(state.apiKey);
  }
})();
