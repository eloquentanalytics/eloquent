/**
 * Human dashboard JavaScript for the models service.
 *
 * Plain ESM, zero dependencies. Richer presentation than agent console:
 * card grid, badges, color-coded pricing, preset pills.
 */

const $ = (id) => document.getElementById(id);

/** Escape HTML entities to prevent XSS when interpolating API data into innerHTML. */
function esc(s) {
  if (s == null) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// --- Auth ---
async function bootstrap() {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      $("account-info").textContent = data.email || data.specialistId;
    } else {
      $("account-info").innerHTML = '<a href="/api/auth/login">Sign in</a>';
    }
  } catch {
    $("account-info").innerHTML = '<a href="/api/auth/login">Sign in</a>';
  }
}

async function api(path) {
  const res = await fetch(path, { credentials: "include" });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

// --- Formatting ---
function fmtCost(v) {
  if (v == null) return "—";
  const perM = v * 1_000_000;
  return `$${perM.toFixed(2)}`;
}

function fmtCtx(v) {
  if (v == null) return "—";
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : `${(v / 1_000).toFixed(0)}k`;
}

function priceClass(costPerToken) {
  if (costPerToken == null) return "";
  const perM = costPerToken * 1_000_000;
  if (perM <= 1) return "price-low";
  if (perM <= 10) return "price-mid";
  return "price-high";
}

function qualityBadge(tier) {
  return `<span class="badge badge-${tier}">${tier}</span>`;
}

function capBadges(model) {
  let html = "";
  if (model.supports_tools) html += '<span class="badge badge-tools">tools</span>';
  if (model.supports_reasoning) html += '<span class="badge badge-reasoning">reasoning</span>';
  if (model.supports_web_search) html += '<span class="badge badge-search">search</span>';
  return html;
}

function statusBadge(status) {
  return `<span class="badge badge-${status}">${status}</span>`;
}

// --- Browse models ---
$("browse-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const params = new URLSearchParams();
  for (const [k, v] of fd.entries()) {
    if (v) params.set(k, v);
  }
  const r = await api(`/api/models?${params}`);
  if (!r.ok) {
    $("browse-output").innerHTML = `<p class="muted">Error: ${esc(r.data?.error || r.status)}</p>`;
    return;
  }

  const models = r.data.models || [];
  if (models.length === 0) {
    $("browse-output").innerHTML = '<p class="muted">No models found.</p>';
    return;
  }

  // Render as table
  let html = `<p class="muted">${esc(r.data.count)} models found, showing ${models.length}</p>`;
  html += '<table><thead><tr>';
  html += '<th>Name</th><th>Publisher</th><th>Quality</th><th>Capabilities</th>';
  html += '<th>Context</th><th>Input $/M</th><th>Output $/M</th>';
  html += '</tr></thead><tbody>';

  for (const m of models) {
    html += '<tr>';
    html += `<td><a href="#" class="model-link" data-id="${esc(m.id)}">${esc(m.display_name || m.id)}</a></td>`;
    html += `<td>${esc(m.publisher_id)}</td>`;
    html += `<td>${qualityBadge(esc(m.quality_tier_id))}</td>`;
    html += `<td>${capBadges(m)}</td>`;
    html += `<td>${fmtCtx(m.context_window_tokens)}</td>`;
    html += `<td class="${priceClass(m.input_cost_per_token)}">${fmtCost(m.input_cost_per_token)}</td>`;
    html += `<td class="${priceClass(m.output_cost_per_token)}">${fmtCost(m.output_cost_per_token)}</td>`;
    html += '</tr>';
  }
  html += '</tbody></table>';
  $("browse-output").innerHTML = html;

  // Attach click handlers for model links
  for (const link of $("browse-output").querySelectorAll(".model-link")) {
    link.addEventListener("click", (ev) => {
      ev.preventDefault();
      showModelDetail(link.dataset.id);
    });
  }
});

// --- Model detail ---
async function showModelDetail(id) {
  const r = await api(`/api/models/${encodeURIComponent(id)}`);
  if (!r.ok) {
    $("detail-output").innerHTML = `<p class="muted">Model not found.</p>`;
    $("model-detail").hidden = false;
    return;
  }
  const m = r.data;
  $("detail-title").textContent = m.display_name || m.id;

  let html = '<dl class="model-card specs" style="display:grid;grid-template-columns:max-content 1fr;gap:.3rem .75rem;">';
  const fields = [
    ["ID", esc(m.id)], ["Publisher", esc(m.publisher_id)], ["Family", esc(m.model_family_id)],
    ["Canonical name", esc(m.canonical_snapshot_name)],
    ["Architecture", esc(m.architecture_group_id || "—")],
    ["Tools", m.supports_tools ? "Yes" : "No"],
    ["Reasoning", m.supports_reasoning ? "Yes" : "No"],
    ["Web search", m.supports_web_search ? "Yes" : "No"],
    ["Context window", fmtCtx(m.context_window_tokens)],
    ["Max output", fmtCtx(m.max_output_tokens)],
    ["Input cost", fmtCost(m.input_cost_per_token) + "/M tokens"],
    ["Output cost", fmtCost(m.output_cost_per_token) + "/M tokens"],
    ["Latency", m.median_latency_ms ? `${esc(m.median_latency_ms)}ms` : "—"],
    ["TTFB", m.median_ttfb_ms ? `${esc(m.median_ttfb_ms)}ms` : "—"],
    ["Intelligence", esc(m.reference_intelligence_score ?? "—")],
    ["Speed", m.reference_tokens_per_second ? `${esc(m.reference_tokens_per_second)} tok/s` : "—"],
    ["Use case", esc(m.primary_usecase_id)], ["Quality tier", esc(m.quality_tier_id)],
    ["Modality", esc(m.primary_modality_id)], ["License", esc(m.license_id)],
    ["Tags", esc(m.tags || "—")],
    ["Released", esc(m.released_at || "—")],
    ["Tokenizer", esc(m.tokenizer_family_id || "—")],
  ];
  for (const [label, value] of fields) {
    html += `<dt>${label}</dt><dd>${value}</dd>`;
  }
  html += '</dl>';

  $("detail-output").innerHTML = html;
  $("model-detail").hidden = false;
  $("model-detail").scrollIntoView({ behavior: "smooth" });
}

$("detail-close").addEventListener("click", () => {
  $("model-detail").hidden = true;
});

// --- Presets ---
async function loadPresets() {
  const r = await api("/api/presets");
  const container = $("preset-pills");
  if (!r.ok || !r.data?.groups) {
    container.innerHTML = '<span class="muted">Could not load presets.</span>';
    return;
  }

  container.innerHTML = "";
  for (const [name, group] of Object.entries(r.data.groups)) {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "pill";
    pill.textContent = `${name} (${group.model_count})`;
    pill.title = group.description;
    pill.dataset.preset = name;
    pill.addEventListener("click", () => resolvePreset(name, pill));
    container.appendChild(pill);
  }
}

async function resolvePreset(name, pillEl) {
  // Toggle active state
  for (const p of $("preset-pills").querySelectorAll(".pill")) {
    p.classList.remove("active");
  }
  if (pillEl) pillEl.classList.add("active");

  const r = await api(`/api/presets/${encodeURIComponent(name)}`);
  if (!r.ok) {
    $("preset-output").innerHTML = `<p class="muted">Error resolving preset.</p>`;
    return;
  }

  const models = r.data.models || [];
  let html = `<p class="muted">${esc(r.data.description)} — ${esc(r.data.model_count)} models</p>`;

  if (models.length === 0) {
    html += '<p class="muted">No models match this preset.</p>';
  } else {
    html += '<table><thead><tr><th>ID</th><th>Alias</th><th>Publisher</th><th>Tags</th></tr></thead><tbody>';
    for (const m of models) {
      html += `<tr><td>${esc(m.id)}</td><td>${esc(m.alias || "—")}</td><td>${esc(m.publisher)}</td><td>${esc(m.tags || "—")}</td></tr>`;
    }
    html += '</tbody></table>';
  }

  $("preset-output").innerHTML = html;
}

// --- Workers ---
async function loadWorkers() {
  const r = await api("/api/workers");
  if (!r.ok) {
    $("worker-output").innerHTML = '<p class="muted">Sign in to view workers.</p>';
    return;
  }

  const workers = r.data.workers || [];
  if (workers.length === 0) {
    $("worker-output").innerHTML = '<p class="muted">No workers configured.</p>';
    return;
  }

  let html = '<table><thead><tr><th>Name</th><th>Provider</th><th>Patterns</th><th>Capacity</th><th>Status</th></tr></thead><tbody>';
  for (const w of workers) {
    const patterns = Array.isArray(w.model_patterns) ? w.model_patterns.join(", ") : String(w.model_patterns);
    html += `<tr>`;
    html += `<td>${esc(w.name)}</td>`;
    html += `<td>${esc(w.provider)}</td>`;
    html += `<td><code>${esc(patterns)}</code></td>`;
    html += `<td>${esc(w.capacity)}</td>`;
    html += `<td>${statusBadge(esc(w.status))}</td>`;
    html += `</tr>`;
  }
  html += '</tbody></table>';
  $("worker-output").innerHTML = html;
}

// --- Init ---
bootstrap();
loadPresets();
loadWorkers();
