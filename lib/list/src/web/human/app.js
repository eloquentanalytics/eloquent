// Human list-curation dashboard — progressive enhancement, no bundler.
//
// Mirrors the lib/account/src/web/human/app.js pattern:
//   - Every sensitive write is marked data-sensitive in the HTML and routed
//     through a focus-trapped confirmation modal (the draft -> commit ceremony
//     described in dev/DESIGNING_WEB_PAGES_FOR_HUMANS.md).
//   - The real boundary is server-side; this is the human-facing layer.
//
// Auth: v1 has no Auth0 yet on list (see SPEC §8). Reads use a bearer token
// taken from a session cookie if present, or from a manual API key input on
// the page if not — same caveat as the agent console. Once Auth0 lands, the
// /api/auth/me + /api/auth/login pattern from lib/account/src/web/human/app.js
// can be dropped in unchanged.

const $ = (id) => document.getElementById(id);
const fmtTime = (s) => (s ? new Date(s).toLocaleString() : "—");
const fmtMoney = (n) => (n == null ? "—" : `$${Number(n).toFixed(4)}`);

let apiKey = null;
let lists = [];
let selectedSlug = null;
let selectedList = null;
let promptRevisions = { definition: [], discovery: [], dedup: [], removal: [] };

// --- agent-steering: weak signals only flag, never block; degrade open. -----
(function detectAutomation() {
  if (navigator.webdriver) document.body.dataset.mode = "suspicious";
})();

// --- one fetch wrapper ------------------------------------------------------
async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (apiKey) headers["authorization"] = `Bearer ${apiKey}`;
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
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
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

function renderFacts(dl, rows) {
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = String(v);
    dl.append(dt, dd);
  }
}

// --- confirmation ceremony (focus-trapped modal) ----------------------------
let pendingCommit = null;
let lastFocused = null;

function openConfirm(phrase, detail, commitFn) {
  pendingCommit = commitFn;
  $("confirm-phrase").textContent = phrase;
  $("confirm-detail").textContent = detail || "";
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
    if (e.shiftKey && idx <= 0) { e.preventDefault(); focusables[focusables.length - 1].focus(); }
    else if (!e.shiftKey && idx === focusables.length - 1) { e.preventDefault(); focusables[0].focus(); }
  }
});

// --- API key prompt (v1 fallback while Auth0 isn't wired) -------------------
function ensureApiKey() {
  if (apiKey) return apiKey;
  // Cookie sniff first; fall back to localStorage; finally prompt.
  const fromStorage = (() => {
    try { return window.localStorage.getItem("list:apiKey"); } catch { return null; }
  })();
  if (fromStorage) { apiKey = fromStorage; return apiKey; }
  const entered = window.prompt(
    "Enter your Eloquent API key to use this dashboard.\n" +
    "(Auth0 sign-in for list lands in a later release. This is the same v1 fallback the agent console uses.)"
  );
  if (entered) {
    apiKey = entered.trim();
    try { window.localStorage.setItem("list:apiKey", apiKey); } catch { /* ignore */ }
  }
  return apiKey;
}

$("signout").addEventListener("click", () => {
  try { window.localStorage.removeItem("list:apiKey"); } catch { /* ignore */ }
  apiKey = null;
  $("account-email").textContent = "Signed out.";
  window.location.reload();
});

// --- lists picker -----------------------------------------------------------
async function loadLists() {
  const r = await api("GET", "/api/list?limit=200");
  if (!r.ok) { showResult($("lists-picker"), r); return; }
  lists = Array.isArray(r.data?.lists) ? r.data.lists : (Array.isArray(r.data) ? r.data : []);
  renderListsPicker();
  if (!selectedSlug && lists.length > 0) {
    selectList(lists[0].slug);
  } else if (selectedSlug) {
    renderListsPicker();
  }
}

function renderListsPicker() {
  const ul = $("lists-picker");
  ul.replaceChildren();
  if (lists.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No lists yet. Create one below.";
    ul.appendChild(li);
    return;
  }
  for (const l of lists) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    if (l.slug === selectedSlug) btn.setAttribute("aria-current", "true");
    const title = document.createElement("strong");
    title.textContent = l.title || l.slug;
    btn.appendChild(title);
    if (Number(l.pending_count) > 0) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = `${l.pending_count} pending`;
      btn.appendChild(badge);
    }
    const slugEl = document.createElement("span");
    slugEl.className = "slug";
    slugEl.textContent = l.slug;
    btn.appendChild(slugEl);
    btn.addEventListener("click", () => selectList(l.slug));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

// --- selected list ----------------------------------------------------------
async function selectList(slug) {
  selectedSlug = slug;
  $("crumb-slug").textContent = slug;
  $("refresh-btn").disabled = false;
  renderListsPicker();
  await Promise.all([loadListHeader(), loadBuckets(), loadPrompts(), loadRuns()]);
}

async function loadListHeader() {
  const r = await api("GET", `/api/list/${encodeURIComponent(selectedSlug)}?status=all&limit=1`);
  if (!r.ok) {
    $("list-title").textContent = selectedSlug;
    showResult($("list-facts"), r);
    return;
  }
  selectedList = r.data;
  $("list-title").textContent = r.data.title || selectedSlug;
  $("list-subtitle").textContent = `Slug: ${selectedSlug}`;
  renderFacts($("list-facts"), [
    ["Confirmed", r.data.item_count ?? "—"],
    ["Pending review", r.data.pending_count ?? "—"],
    ["Last refreshed", fmtTime(r.data.last_refreshed_at)],
  ]);
  $("buckets").hidden = false;
  $("prompts").hidden = false;
  $("runs").hidden = false;
}

// --- buckets (confirmed / pending / rejected) -------------------------------
const buckets = ["confirmed", "pending", "rejected"];

for (const b of buckets) {
  $(`tab-${b}`).addEventListener("click", () => switchBucket(b));
}

function switchBucket(active) {
  for (const b of buckets) {
    const tab = $(`tab-${b}`);
    const panel = $(`bucket-${b}`);
    const isActive = b === active;
    tab.setAttribute("aria-selected", isActive ? "true" : "false");
    panel.hidden = !isActive;
  }
}

async function loadBuckets() {
  await Promise.all([
    loadBucket("confirmed", $("confirmed-table"), renderConfirmedTable),
    loadBucket("pending", $("pending-table"), renderPendingQueue),
    loadBucket("rejected", $("rejected-table"), renderRejectedTable),
  ]);
}

async function loadBucket(status, el, renderer) {
  const r = await api("GET", `/api/list/${encodeURIComponent(selectedSlug)}?status=${status}&limit=200`);
  if (!r.ok) { showResult(el, r); return; }
  const items = r.data.items || [];
  $(`count-${status}`).textContent = items.length;
  el.replaceChildren(renderer(items));
}

function renderConfirmedTable(items) {
  if (items.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No confirmed items yet. Trigger a refresh to discover candidates.";
    return p;
  }
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Confirmed items</caption>" +
    "<thead><tr>" +
    "<th scope='col'>Label</th>" +
    "<th scope='col'>Source</th>" +
    "<th scope='col'>Discovered by</th>" +
    "<th scope='col'>Added</th>" +
    "<th scope='col'>Judge tally</th>" +
    "<th scope='col'>Actions</th>" +
    "</tr></thead>";
  const tbody = document.createElement("tbody");
  for (const it of items) {
    const tr = document.createElement("tr");

    const labelTd = document.createElement("td");
    const strong = document.createElement("strong");
    strong.textContent = it.label;
    labelTd.appendChild(strong);
    if (it.body) {
      const p = document.createElement("div");
      p.className = "muted";
      p.textContent = it.body;
      labelTd.appendChild(p);
    }
    tr.appendChild(labelTd);

    const srcTd = document.createElement("td");
    if (it.provenance?.source_url) {
      const a = document.createElement("a");
      a.href = it.provenance.source_url;
      a.rel = "noopener noreferrer";
      a.target = "_blank";
      a.textContent = new URL(it.provenance.source_url).hostname;
      srcTd.appendChild(a);
    } else {
      srcTd.textContent = "—";
    }
    tr.appendChild(srcTd);

    const byTd = document.createElement("td");
    byTd.textContent = it.provenance?.discovered_by || "—";
    tr.appendChild(byTd);

    const addedTd = document.createElement("td");
    addedTd.textContent = fmtTime(it.confirmed_at || it.created_at);
    tr.appendChild(addedTd);

    const tallyTd = document.createElement("td");
    tallyTd.textContent = formatJudgeTally(it.provenance?.judge_votes);
    tr.appendChild(tallyTd);

    const actionsTd = document.createElement("td");
    actionsTd.className = "actions";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "danger";
    btn.setAttribute("data-sensitive", "remove-item");
    btn.textContent = "Remove";
    btn.addEventListener("click", () => removeItem(it));
    const cons = document.createElement("span");
    cons.className = "consequence";
    cons.textContent = "Removes this item from the list and feeds it back as a negative example.";
    actionsTd.appendChild(btn);
    actionsTd.appendChild(cons);
    tr.appendChild(actionsTd);

    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function formatJudgeTally(votes) {
  if (!votes) return "—";
  const yes = votes.yes ?? 0;
  const no = votes.no ?? 0;
  const total = yes + no + (votes.abstain ?? 0);
  const avg = votes.avg_confidence != null ? `, avg ${Number(votes.avg_confidence).toFixed(2)}` : "";
  return `${yes}/${total} yes${avg}`;
}

function renderPendingQueue(items) {
  if (items.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Review queue is clear.";
    return p;
  }
  const wrap = document.createElement("div");
  for (const it of items) {
    wrap.appendChild(renderCandidateCard(it));
  }
  return wrap;
}

function renderCandidateCard(it) {
  const card = document.createElement("article");
  card.className = "candidate";

  const header = document.createElement("header");
  const h = document.createElement("h3");
  h.textContent = it.label;
  header.appendChild(h);
  if (it.provenance?.source_url) {
    const a = document.createElement("a");
    a.className = "src";
    a.href = it.provenance.source_url;
    a.rel = "noopener noreferrer";
    a.target = "_blank";
    try { a.textContent = new URL(it.provenance.source_url).hostname; }
    catch { a.textContent = it.provenance.source_url; }
    header.appendChild(a);
  }
  card.appendChild(header);

  if (it.body) {
    const body = document.createElement("p");
    body.className = "body";
    body.textContent = it.body;
    card.appendChild(body);
  }

  // Dedup decision: ambiguous calls out why.
  const dedup = it.provenance?.dedup;
  if (dedup) {
    const d = document.createElement("p");
    d.className = `dedup ${dedup.decision === "ambiguous" ? "ambiguous" : ""}`.trim();
    let txt = `Dedup: ${dedup.decision}`;
    if (dedup.matched_label) txt += ` — looks similar to "${dedup.matched_label}"`;
    if (dedup.reasoning) txt += `. ${dedup.reasoning}`;
    d.textContent = txt;
    card.appendChild(d);
  }

  // Per-judge vote chips
  const votes = it.provenance?.judge_votes?.entries || [];
  if (votes.length > 0) {
    const votesWrap = document.createElement("div");
    votesWrap.className = "votes";
    for (const v of votes) {
      votesWrap.appendChild(renderVoteChip(v));
    }
    card.appendChild(votesWrap);
  }

  // Accept / Reject buttons with consequence text right next to them.
  const actions = document.createElement("div");
  actions.className = "actions";

  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "ok";
  accept.setAttribute("data-sensitive", "accept-item");
  accept.textContent = "Accept";
  accept.addEventListener("click", () => decideItem(it, "accept"));
  actions.appendChild(accept);

  const reject = document.createElement("button");
  reject.type = "button";
  reject.className = "danger";
  reject.setAttribute("data-sensitive", "reject-item");
  reject.textContent = "Reject";
  reject.addEventListener("click", () => decideItem(it, "reject"));
  actions.appendChild(reject);

  const cons = document.createElement("span");
  cons.className = "consequence";
  cons.textContent =
    "Accept moves this to Confirmed and appends a positive example for the next run. " +
    "Reject moves it to Rejected and appends a negative example.";
  actions.appendChild(cons);
  card.appendChild(actions);

  return card;
}

function renderVoteChip(v) {
  const verdict = (v.verdict || "abstain").toLowerCase();
  const chip = document.createElement("span");
  chip.className = `chip ${verdict}`;
  const det = document.createElement("details");
  const sum = document.createElement("summary");
  const confPart = v.confidence != null ? ` ${Number(v.confidence).toFixed(2)}` : "";
  sum.textContent = `${v.model || "judge"}: ${verdict}${confPart}`;
  det.appendChild(sum);
  if (v.reasoning) {
    const body = document.createElement("div");
    body.textContent = v.reasoning;
    det.appendChild(body);
  }
  chip.appendChild(det);
  return chip;
}

function renderRejectedTable(items) {
  if (items.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Nothing rejected yet.";
    return p;
  }
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Rejected candidates</caption>" +
    "<thead><tr><th scope='col'>Label</th><th scope='col'>When</th><th scope='col'>Tally</th></tr></thead>";
  const tbody = document.createElement("tbody");
  for (const it of items) {
    const tr = document.createElement("tr");
    const td1 = document.createElement("td");
    td1.textContent = it.label;
    tr.appendChild(td1);
    const td2 = document.createElement("td");
    td2.textContent = fmtTime(it.created_at);
    tr.appendChild(td2);
    const td3 = document.createElement("td");
    td3.textContent = formatJudgeTally(it.provenance?.judge_votes);
    tr.appendChild(td3);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

// --- decisions (accept / reject / remove) -----------------------------------
function decideItem(item, decision) {
  const phrase =
    decision === "accept"
      ? `Confirm: accept "${item.label}" onto list "${selectedSlug}".`
      : `Confirm: reject "${item.label}" from list "${selectedSlug}".`;
  const detail =
    decision === "accept"
      ? "This moves the item to Confirmed and appends it as a positive few-shot example for the next discovery and judging runs."
      : "This moves the item to Rejected and appends it as a negative few-shot example for the next discovery and judging runs.";
  openConfirm(phrase, detail, async () => {
    const r = await api("POST", `/api/list/${encodeURIComponent(selectedSlug)}/items/${encodeURIComponent(item.id)}/decision`, { decision });
    if (!r.ok) { showResult($("pending-table"), r); return; }
    await Promise.all([loadListHeader(), loadBuckets(), loadLists()]);
  });
}

function removeItem(item) {
  openConfirm(
    `Confirm: remove "${item.label}" from list "${selectedSlug}".`,
    "This drops the item from Confirmed and appends a negative example (with a note that it was previously confirmed) for the next runs.",
    async () => {
      const r = await api("POST", `/api/list/${encodeURIComponent(selectedSlug)}/items/${encodeURIComponent(item.id)}/decision`, { decision: "remove" });
      if (!r.ok) { showResult($("confirmed-table"), r); return; }
      await Promise.all([loadListHeader(), loadBuckets(), loadLists()]);
    },
  );
}

// --- prompts panel ----------------------------------------------------------
async function loadPrompts() {
  const r = await api("GET", `/api/list/${encodeURIComponent(selectedSlug)}/prompts`);
  if (!r.ok) { showResult($("prompts-output"), r); return; }
  promptRevisions = r.data.revisions || r.data || {};
  const kinds = ["definition", "discovery", "dedup", "removal"];
  const form = $("prompts-form");
  for (const k of kinds) {
    const revs = promptRevisions[k] || [];
    const active = revs.find((rev) => rev.active) || revs[0];
    const ta = form.elements[k];
    if (ta) ta.value = active?.prompt || "";
    const label = $(`active-${k}`);
    if (active) {
      label.textContent = `(active rev ${shortId(active.id)} since ${fmtTime(active.created_at)})`;
    } else {
      label.textContent = "(no active revision)";
    }
  }
  renderPromptHistory();
}

function shortId(id) {
  return id ? String(id).slice(0, 8) : "—";
}

function renderPromptHistory() {
  const body = $("prompt-history-body");
  body.replaceChildren();
  const kinds = ["definition", "discovery", "dedup", "removal"];
  for (const k of kinds) {
    const section = document.createElement("section");
    const h = document.createElement("h3");
    h.textContent = `${k} history`;
    section.appendChild(h);
    const revs = promptRevisions[k] || [];
    if (revs.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No revisions.";
      section.appendChild(p);
    }
    for (const rev of revs) {
      const div = document.createElement("div");
      div.className = "revision";
      const hd = document.createElement("header");
      const left = document.createElement("span");
      left.textContent = `rev ${shortId(rev.id)} — ${fmtTime(rev.created_at)}`;
      hd.appendChild(left);
      if (rev.active) {
        const tag = document.createElement("span");
        tag.className = "active-tag";
        tag.textContent = "ACTIVE";
        hd.appendChild(tag);
      }
      div.appendChild(hd);
      const pb = document.createElement("p");
      pb.className = "body";
      pb.textContent = rev.prompt;
      div.appendChild(pb);
      section.appendChild(div);
    }
    body.appendChild(section);
  }
}

$("prompts-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = {};
  const changed = [];
  for (const k of ["definition", "discovery", "dedup", "removal"]) {
    const newVal = String(fd.get(k) ?? "").trim();
    const active = (promptRevisions[k] || []).find((r) => r.active);
    const oldVal = (active?.prompt || "").trim();
    if (newVal && newVal !== oldVal) {
      body[k] = newVal;
      changed.push(k);
    }
  }
  if (changed.length === 0) {
    showResult($("prompts-output"), { ok: false, status: 0, data: { error: "No prompt changes to save." } });
    return;
  }
  openConfirm(
    `Confirm: save new ${changed.join(", ")} prompt revision(s) on list "${selectedSlug}".`,
    "Each changed prompt becomes a new revision. The previous text stays in history; future runs will use the new active text.",
    async () => {
      const r = await api("PATCH", `/api/list/${encodeURIComponent(selectedSlug)}/prompts`, body);
      if (!r.ok) { showResult($("prompts-output"), r); return; }
      showResult($("prompts-output"), r, `Saved ${changed.length} new revision(s).`);
      await loadPrompts();
    },
  );
});

// --- "Check again" refresh button -------------------------------------------
$("refresh-btn").addEventListener("click", () => {
  if (!selectedSlug) return;
  openConfirm(
    `Confirm: refresh list "${selectedSlug}" — this will spend tokens.`,
    "This runs discovery, dedup, and a judge panel. Estimated cost depends on the configured per-run ceiling " +
    "(LIST_MAX_RUN_COST_USD, default $5.00). The run will stop early if the ceiling is hit.",
    async () => {
      const r = await api("POST", `/api/list/${encodeURIComponent(selectedSlug)}/refresh`, { sync: false });
      if (!r.ok) { showResult($("list-facts"), r); return; }
      const msg = r.data?.run_id ? `Refresh started (run ${shortId(r.data.run_id)}).` : "Refresh started.";
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = msg + " Reload or expand Runs history below for status.";
      $("list-facts").appendChild(note);
      await loadRuns();
    },
  );
});

// --- runs history -----------------------------------------------------------
async function loadRuns() {
  const r = await api("GET", `/api/list/${encodeURIComponent(selectedSlug)}/runs?limit=10`);
  if (!r.ok) { showResult($("runs-table"), r); return; }
  const runs = r.data.runs || [];
  if (runs.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No runs yet.";
    $("runs-table").replaceChildren(p);
    return;
  }
  const table = document.createElement("table");
  table.innerHTML =
    "<caption>Last 10 runs</caption>" +
    "<thead><tr>" +
    "<th scope='col'>Started</th>" +
    "<th scope='col'>Trigger</th>" +
    "<th scope='col'>Duration</th>" +
    "<th scope='col'>Discovered</th>" +
    "<th scope='col'>Deduped</th>" +
    "<th scope='col'>Accepted</th>" +
    "<th scope='col'>Pending</th>" +
    "<th scope='col'>Rejected</th>" +
    "<th scope='col'>Removed</th>" +
    "<th scope='col'>Cost</th>" +
    "</tr></thead>";
  const tbody = document.createElement("tbody");
  for (const run of runs) {
    const tr = document.createElement("tr");
    const duration = run.started_at && run.completed_at
      ? `${Math.round((new Date(run.completed_at) - new Date(run.started_at)) / 1000)}s`
      : (run.completed_at ? "—" : "running…");
    const cells = [
      fmtTime(run.started_at),
      run.trigger || "—",
      duration,
      run.discovered ?? 0,
      run.deduped ?? 0,
      run.judged_accepted ?? 0,
      run.judged_pending ?? 0,
      run.judged_rejected ?? 0,
      run.removed ?? 0,
      fmtMoney(run.cost_usd),
    ];
    for (const c of cells) {
      const td = document.createElement("td");
      td.textContent = String(c);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  $("runs-table").replaceChildren(table);
}

// --- new list form ----------------------------------------------------------
$("new-list-btn").addEventListener("click", () => {
  const panel = $("new-list-panel");
  panel.hidden = false;
  panel.open = true;
});

$("new-list-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = {
    slug: String(fd.get("slug") || "").trim(),
    title: String(fd.get("title") || "").trim(),
    definition: String(fd.get("definition") || "").trim(),
    discovery: String(fd.get("discovery") || "").trim(),
    dedup: String(fd.get("dedup") || "").trim(),
    removal: String(fd.get("removal") || "").trim(),
  };
  openConfirm(
    `Confirm: create new list "${body.slug}" with four policy prompts.`,
    "Creating the list spends no tokens. The first refresh you trigger afterwards will spend tokens.",
    async () => {
      const r = await api("POST", "/api/list", body);
      if (!r.ok) { window.alert(`Create failed: ${JSON.stringify(r.data)}`); return; }
      e.target.reset();
      $("new-list-panel").open = false;
      await loadLists();
      selectList(body.slug);
    },
  );
});

// --- boot -------------------------------------------------------------------
(async function boot() {
  ensureApiKey();
  $("account-email").textContent = apiKey ? "API key loaded" : "No API key";
  await loadLists();
})();
