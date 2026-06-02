// Result detail page — dense, credibility-focused layout
(async function () {
  var path = window.location.pathname;
  var match = path.match(/\/result\/(.+)/);
  if (!match) {
    document.getElementById("result-loading").innerHTML = '<div class="alert alert-error">Invalid result URL.</div>';
    return;
  }
  var resultId = match[1];

  let pollData = null;
  let allRegistryModels = null;
  let currentSort = { key: "vote", dir: "asc" };
  let currentFilter = "all";
  let refreshTimer = null;

  // ── Subscription state ─────────────────────────────────────
  let isAuthenticated = false;
  let isSubscribed = false;

  async function checkAuth() {
    try {
      var res = await fetch("/api/auth/me", { credentials: "same-origin" });
      isAuthenticated = res.ok;
    } catch { isAuthenticated = false; }
  }

  async function checkSubscription() {
    if (!isAuthenticated) return;
    try {
      var res = await fetch("/api/subscriptions/" + resultId, { credentials: "same-origin" });
      if (res.ok) {
        var data = await res.json();
        isSubscribed = data.subscribed;
      }
    } catch { /* ignore */ }
  }

  async function toggleSubscription() {
    if (!isAuthenticated) {
      window.location.href = "/api/auth/login?returnTo=" + encodeURIComponent("/result/" + resultId);
      return;
    }
    var method = isSubscribed ? "DELETE" : "POST";
    try {
      var res = await fetch("/api/subscriptions/" + resultId, { method: method, credentials: "same-origin" });
      if (res.ok) {
        var data = await res.json();
        isSubscribed = data.subscribed;
        renderSubscribeButton();
      }
    } catch { /* ignore */ }
  }

  function renderSubscribeButton() {
    var btn = document.getElementById("btn-subscribe");
    if (!btn) return;
    if (isSubscribed) {
      btn.innerHTML =
        '<svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>' +
        'Subscribed';
      btn.classList.add("bg-slate-800", "text-white", "border-slate-800");
      btn.classList.remove("bg-white", "text-slate-600", "border-slate-200", "hover:bg-slate-50");
    } else {
      btn.innerHTML =
        '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>' +
        'Subscribe';
      btn.classList.remove("bg-slate-800", "text-white", "border-slate-800");
      btn.classList.add("bg-white", "text-slate-600", "border-slate-200", "hover:bg-slate-50");
    }
  }

  // ── Utilities ──────────────────────────────────────────────

  function escapeHtml(str) {
    if (!str) return "";
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function parseModelId(modelId) {
    if (!modelId) return { display: "Unknown", provider: "Unknown", route: "", raw: modelId };
    // Format: route::publisher::provider::model_name
    var parts = modelId.split("::");
    if (parts.length >= 4) {
      return { display: parts[3], provider: parts[1], route: parts[0], raw: modelId };
    }
    if (parts.length === 3) {
      return { display: parts[2], provider: parts[1], route: parts[0], raw: modelId };
    }
    return { display: modelId, provider: guessProvider(modelId), route: "", raw: modelId };
  }

  function guessProvider(id) {
    if (!id) return "Unknown";
    var lower = id.toLowerCase();
    if (lower.includes("anthropic") || lower.includes("claude")) return "anthropic";
    if (lower.includes("openai") || lower.includes("gpt") || lower.includes("o1") || lower.includes("o3") || lower.includes("o4")) return "openai";
    if (lower.includes("google") || lower.includes("gemini")) return "google";
    if (lower.includes("meta") || lower.includes("llama")) return "meta-llama";
    if (lower.includes("mistral") || lower.includes("mixtral")) return "mistralai";
    if (lower.includes("deepseek")) return "deepseek";
    if (lower.includes("cohere") || lower.includes("command")) return "cohere";
    if (lower.includes("qwen")) return "qwen";
    return "other";
  }

  var providerColors = {
    anthropic:  { bg: "bg-orange-50", text: "text-orange-700", border: "border-orange-200", dot: "#ea580c" },
    openai:     { bg: "bg-emerald-50", text: "text-emerald-800", border: "border-emerald-200", dot: "#059669" },
    google:     { bg: "bg-blue-50", text: "text-blue-700", border: "border-blue-200", dot: "#2563eb" },
    "meta-llama": { bg: "bg-indigo-50", text: "text-indigo-700", border: "border-indigo-200", dot: "#4f46e5" },
    mistralai:  { bg: "bg-sky-50", text: "text-sky-700", border: "border-sky-200", dot: "#0284c7" },
    deepseek:   { bg: "bg-blue-50", text: "text-blue-800", border: "border-blue-300", dot: "#1d4ed8" },
    cohere:     { bg: "bg-rose-50", text: "text-rose-700", border: "border-rose-200", dot: "#e11d48" },
    qwen:       { bg: "bg-violet-50", text: "text-violet-700", border: "border-violet-200", dot: "#7c3aed" },
  };

  function getProviderStyle(provider) {
    return providerColors[provider] || { bg: "bg-slate-50", text: "text-slate-600", border: "border-slate-200", dot: "#64748b" };
  }

  function providerLabel(provider) {
    var labels = {
      anthropic: "Anthropic", openai: "OpenAI", google: "Google",
      "meta-llama": "Meta", mistralai: "Mistral", deepseek: "DeepSeek",
      cohere: "Cohere", qwen: "Qwen", other: "Other",
    };
    return labels[provider] || provider;
  }

  function formatCost(cost) {
    if (cost == null || cost === 0) return "$0.0000";
    if (cost < 0.0001) return "<$0.0001";
    return "$" + cost.toFixed(4);
  }

  function formatLatency(ms) {
    if (!ms) return "-";
    if (ms < 1000) return ms + "ms";
    return (ms / 1000).toFixed(1) + "s";
  }

  // ── Data Loading ───────────────────────────────────────────

  async function loadResult() {
    try {
      var res = await fetch("/api/results/" + encodeURIComponent(resultId));
      if (!res.ok) {
        document.getElementById("result-loading").innerHTML = '<div class="alert alert-error">Result not found.</div>';
        return;
      }
      pollData = await res.json();
      renderPage();
    } catch {
      document.getElementById("result-loading").innerHTML = '<div class="alert alert-error">Failed to load result.</div>';
    }
  }

  // ── Computed values ────────────────────────────────────────

  function computeStats(data) {
    var votes = data.votes || [];
    var totalCost = 0;
    var successVotes = [];
    var failedVotes = [];
    var providers = {};

    votes.forEach(function (v) {
      var parsed = parseModelId(v.model_id);
      totalCost += v.estimated_cost || 0;
      if (v.success) {
        successVotes.push(v);
      } else {
        failedVotes.push(v);
      }
      if (!providers[parsed.provider]) providers[parsed.provider] = { votes: {}, total: 0, succeeded: 0 };
      providers[parsed.provider].total++;
      if (v.success) {
        providers[parsed.provider].succeeded++;
        var opt = v.chosen_option || "(none)";
        providers[parsed.provider].votes[opt] = (providers[parsed.provider].votes[opt] || 0) + 1;
      }
    });

    // If API provides total_cost_usd, prefer that (includes server-side accounting)
    if (data.total_cost_usd != null) totalCost = data.total_cost_usd;

    var totalValidVotes = 0;
    var tally = data.tally || {};
    Object.values(tally).forEach(function (c) { totalValidVotes += c; });

    var winnerCount = tally[data.winning_option] || 0;
    var consensusPct = totalValidVotes > 0 ? Math.round((winnerCount / totalValidVotes) * 100) : 0;

    return {
      totalCost: totalCost,
      totalValidVotes: totalValidVotes,
      successVotes: successVotes,
      failedVotes: failedVotes,
      providers: providers,
      consensusPct: consensusPct,
      winnerCount: winnerCount,
    };
  }

  // ── Render ─────────────────────────────────────────────────

  function renderPage() {
    var data = pollData;
    document.getElementById("result-loading").style.display = "none";
    document.getElementById("result-content").style.display = "block";

    var stats = computeStats(data);

    renderHeader(data, stats);
    renderMetrics(data, stats);
    renderTally(data, stats);
    renderProviderBreakdown(data, stats);
    renderModelsTable(data, stats);
    renderMethodology(data, stats);
    renderAuditLog(data, stats);
    wireAddModels(data);

    // Auto-refresh while poll is still running
    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
    if (data.status === "running") {
      refreshTimer = setTimeout(function () { loadResult(); }, 3000);
    }
  }

  // ── 1. Header ──────────────────────────────────────────────

  function renderHeader(data, stats) {
    var statusBadge = data.winning_option
      ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-200">Complete</span>'
      : data.is_tie
        ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-200">Tie</span>'
        : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700">Running</span>';

    var visBadge = (data.visibility === "public")
      ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">Public</span>'
      : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-slate-100 text-slate-500">Private</span>';

    var termBadge = "";
    if (data.early_terminated && data.termination_reason) {
      var reason = data.termination_reason.replace(/_/g, " ");
      termBadge = '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-sky-50 text-sky-700 border border-sky-200">' + escapeHtml(reason) + '</span>';
    }

    document.getElementById("section-header").innerHTML =
      '<div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-200 pb-4">' +
        '<div class="flex-1 min-w-0">' +
          '<div class="flex flex-wrap items-center gap-1.5 mb-2">' + statusBadge + visBadge + termBadge + '</div>' +
          '<h1 class="text-xl sm:text-2xl font-serif text-slate-900 leading-tight mb-1" title="' + escapeHtml(data.question) + '">' + escapeHtml(data.question || "Poll Result") + '</h1>' +
          '<p class="text-[11px] font-mono text-slate-400">' + escapeHtml(data.poll_id) + ' &middot; ' + new Date(data.created_at).toLocaleString() + (data.surface ? ' &middot; via ' + escapeHtml(data.surface) : '') + '</p>' +
        '</div>' +
        '<div class="flex gap-2 flex-shrink-0">' +
          '<button id="btn-subscribe" class="px-3 py-1.5 bg-white border border-slate-200 rounded-full text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors flex items-center gap-1.5" title="Subscribe">' +
            '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>' +
            'Subscribe' +
          '</button>' +
          '<button id="btn-copy-link" class="px-3 py-1.5 bg-white border border-slate-200 rounded-full text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors flex items-center gap-1.5" title="Copy link">' +
            '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>' +
            'Copy Link' +
          '</button>' +
        '</div>' +
      '</div>';

    document.getElementById("btn-subscribe").addEventListener("click", toggleSubscription);
    renderSubscribeButton();

    document.getElementById("btn-copy-link").addEventListener("click", function () {
      navigator.clipboard.writeText(window.location.href).then(function () {
        var btn = document.getElementById("btn-copy-link");
        btn.textContent = "Copied!";
        setTimeout(function () { btn.innerHTML = '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>Copy Link'; }, 1500);
      });
    });
  }

  // ── 2. Metrics Ribbon ──────────────────────────────────────

  function renderMetrics(data, stats) {
    function metric(label, value, sublabel) {
      return '<div class="bg-white rounded-lg border border-slate-200 px-3 py-2.5 text-center">' +
        '<div class="text-lg font-bold text-slate-900 leading-tight">' + value + '</div>' +
        '<div class="text-[10px] text-slate-500 uppercase tracking-wider font-medium mt-0.5">' + label + '</div>' +
        (sublabel ? '<div class="text-[10px] text-slate-400 mt-0.5">' + sublabel + '</div>' : '') +
      '</div>';
    }

    var successRate = data.models_requested > 0 ? Math.round((data.models_succeeded / data.models_requested) * 100) : 0;
    var runtimeSec = ((data.timing?.total_ms || 0) / 1000).toFixed(1);

    var metricsHtml = "";
    metricsHtml += metric("Models Polled", data.models_succeeded + "/" + data.models_requested, data.models_failed > 0 ? data.models_failed + " failed" : null);
    metricsHtml += metric("Success Rate", successRate + "%", null);
    metricsHtml += metric("Consensus", stats.consensusPct > 0 ? stats.consensusPct + "%" : "N/A", data.winning_option ? escapeHtml(data.winning_option) : null);
    metricsHtml += metric("Total Cost", formatCost(stats.totalCost), null);
    metricsHtml += metric("Runtime", runtimeSec + "s", data.timing?.gather_ms ? "gather: " + formatLatency(data.timing.gather_ms) : null);
    metricsHtml += metric("Poll Type", (data.poll_type || "fptp").toUpperCase(), data.confidence_threshold ? "conf: " + (data.confidence_threshold * 100).toFixed(1) + "%" : null);

    document.getElementById("section-metrics").innerHTML = metricsHtml;
  }

  // ── 3. Tally ───────────────────────────────────────────────

  function renderTally(data, stats) {
    var tally = data.tally || {};
    var sorted = Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a]; });

    var barsHtml = "";
    sorted.forEach(function (opt, idx) {
      var count = tally[opt];
      var pct = stats.totalValidVotes > 0 ? Math.round((count / stats.totalValidVotes) * 100) : 0;
      var isWinner = opt === data.winning_option;
      var barColor = isWinner ? "bg-slate-800" : "bg-slate-400";
      barsHtml +=
        '<div class="mb-2.5">' +
          '<div class="flex justify-between text-xs mb-1">' +
            '<span class="font-semibold text-slate-800 truncate mr-2' + (isWinner ? ' flex items-center gap-1' : '') + '">' +
              (isWinner ? '<svg class="w-3 h-3 text-emerald-600 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" /></svg>' : '') +
              escapeHtml(opt) +
            '</span>' +
            '<span class="text-slate-500 flex-shrink-0">' + count + ' (' + pct + '%)</span>' +
          '</div>' +
          '<div class="h-4 bg-slate-100 rounded overflow-hidden border border-slate-200">' +
            '<div class="h-full ' + barColor + ' rounded transition-all duration-500" style="width:' + pct + '%"></div>' +
          '</div>' +
        '</div>';
    });

    // Options that got 0 votes
    (data.options || []).forEach(function (opt) {
      if (tally[opt] === undefined) {
        barsHtml +=
          '<div class="mb-2.5">' +
            '<div class="flex justify-between text-xs mb-1">' +
              '<span class="font-semibold text-slate-400 truncate mr-2">' + escapeHtml(opt) + '</span>' +
              '<span class="text-slate-400">0 (0%)</span>' +
            '</div>' +
            '<div class="h-4 bg-slate-100 rounded overflow-hidden border border-slate-200"></div>' +
          '</div>';
      }
    });

    document.getElementById("section-tally").innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-5 h-full">' +
        '<div class="flex justify-between items-center mb-4">' +
          '<h3 class="text-sm font-semibold text-slate-800">Vote Tally</h3>' +
          '<span class="text-[10px] font-mono bg-slate-50 border border-slate-200 px-1.5 py-0.5 rounded text-slate-500">' +
            stats.totalValidVotes + ' valid votes</span>' +
        '</div>' +
        barsHtml +
      '</div>';
  }

  // ── 4. Provider Breakdown ──────────────────────────────────

  function renderProviderBreakdown(data, stats) {
    var providers = stats.providers;
    var providerKeys = Object.keys(providers).sort(function (a, b) { return providers[b].succeeded - providers[a].succeeded; });

    if (providerKeys.length === 0) {
      document.getElementById("section-provider-breakdown").innerHTML = "";
      return;
    }

    var cardsHtml = '<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">';

    providerKeys.forEach(function (prov) {
      var p = providers[prov];
      var style = getProviderStyle(prov);
      var voteEntries = Object.entries(p.votes).sort(function (a, b) { return b[1] - a[1]; });

      var votesHtml = "";
      voteEntries.forEach(function (entry) {
        votesHtml += '<div class="flex justify-between text-[10px]">' +
          '<span class="truncate text-slate-600 mr-1">' + escapeHtml(entry[0]) + '</span>' +
          '<span class="font-mono text-slate-500 flex-shrink-0">' + entry[1] + '</span>' +
        '</div>';
      });

      cardsHtml +=
        '<div class="bg-white rounded-lg border border-slate-200 p-3">' +
          '<div class="flex items-center gap-1.5 mb-2">' +
            '<div class="w-2 h-2 rounded-full" style="background:' + style.dot + '"></div>' +
            '<span class="text-xs font-bold text-slate-800">' + escapeHtml(providerLabel(prov)) + '</span>' +
            '<span class="text-[10px] text-slate-400 ml-auto">' + p.succeeded + '/' + p.total + '</span>' +
          '</div>' +
          '<div class="space-y-0.5">' + votesHtml + '</div>' +
        '</div>';
    });

    cardsHtml += '</div>';

    document.getElementById("section-provider-breakdown").innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-5 h-full">' +
        '<h3 class="text-sm font-semibold text-slate-800 mb-3">Provider Consensus</h3>' +
        cardsHtml +
      '</div>';
  }

  // ── 5. Models Table ────────────────────────────────────────

  function getFilteredSortedVotes(data) {
    var votes = (data.votes || []).slice();

    // Filter
    if (currentFilter === "success") votes = votes.filter(function (v) { return v.success; });
    if (currentFilter === "failed") votes = votes.filter(function (v) { return !v.success; });

    // Sort
    votes.sort(function (a, b) {
      var dir = currentSort.dir === "asc" ? 1 : -1;
      switch (currentSort.key) {
        case "model":
          return dir * (parseModelId(a.model_id).display.localeCompare(parseModelId(b.model_id).display));
        case "provider":
          return dir * (parseModelId(a.model_id).provider.localeCompare(parseModelId(b.model_id).provider));
        case "vote":
          return dir * ((a.chosen_option || "").localeCompare(b.chosen_option || ""));
        case "latency":
          return dir * ((a.latency_ms || 0) - (b.latency_ms || 0));
        case "cost":
          return dir * ((a.estimated_cost || 0) - (b.estimated_cost || 0));
        default:
          return 0;
      }
    });

    return votes;
  }

  function renderModelsTable(data, stats) {
    var votes = getFilteredSortedVotes(data);

    // Filters
    var filterHtml = "";
    ["all", "success", "failed"].forEach(function (f) {
      var count = f === "all" ? (data.votes || []).length : f === "success" ? stats.successVotes.length : stats.failedVotes.length;
      var active = currentFilter === f;
      filterHtml += '<button data-filter="' + f + '" class="px-2 py-1 rounded-full border transition-all ' +
        (active ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300') +
        '">' + f.charAt(0).toUpperCase() + f.slice(1) + ' (' + count + ')</button>';
    });
    document.getElementById("models-filters").innerHTML = filterHtml;

    // Table body
    var tbody = "";
    if (votes.length === 0) {
      tbody = '<tr><td colspan="6" class="px-3 py-6 text-center text-slate-400 italic text-xs">No matching votes.</td></tr>';
    } else {
      votes.forEach(function (v) {
        var parsed = parseModelId(v.model_id);
        var style = getProviderStyle(parsed.provider);
        var statusCell = v.success
          ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">OK</span>'
          : '<span class="inline-flex items-center gap-1.5">' +
              '<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">Err</span>' +
              '<button class="retry-model-btn inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition-colors" data-retry-model-id="' + escapeHtml(v.model_id) + '" title="Retry this model">' +
                '<svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>' +
                'Retry' +
              '</button>' +
            '</span>';
        var voteCell = v.chosen_option
          ? '<span class="font-semibold text-slate-800">' + escapeHtml(v.chosen_option) + '</span>'
          : '<span class="text-slate-400 italic">' + (v.error ? "Failed" : "None") + '</span>';

        tbody +=
          '<tr class="hover:bg-slate-50 transition-colors cursor-pointer group" data-model-audit-id="' + escapeHtml(v.model_id) + '">' +
            '<td class="px-3 py-2 max-w-[200px]"><div class="font-mono text-[11px] text-slate-700 truncate group-hover:text-primary transition-colors" title="' + escapeHtml(v.model_id) + '">' + escapeHtml(parsed.display) + '</div></td>' +
            '<td class="px-3 py-2"><span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ' + style.bg + ' ' + style.text + ' ' + style.border + '"><span class="w-1.5 h-1.5 rounded-full" style="background:' + style.dot + '"></span>' + escapeHtml(providerLabel(parsed.provider)) + '</span></td>' +
            '<td class="px-3 py-2">' + statusCell + '</td>' +
            '<td class="px-3 py-2">' + voteCell + '</td>' +
            '<td class="px-3 py-2 text-right font-mono text-[11px] text-slate-500">' + formatLatency(v.latency_ms) + '</td>' +
            '<td class="px-3 py-2 text-right font-mono text-[11px] text-slate-500">' + formatCost(v.estimated_cost) + '</td>' +
          '</tr>';
      });
    }

    document.getElementById("models-table-body").innerHTML = tbody;

    // Wire filter buttons
    document.querySelectorAll("#models-filters button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        currentFilter = btn.getAttribute("data-filter");
        renderModelsTable(pollData, computeStats(pollData));
      });
    });

    // Wire sort headers
    document.querySelectorAll("th[data-sort]").forEach(function (th) {
      th.onclick = function () {
        var key = th.getAttribute("data-sort");
        if (currentSort.key === key) {
          currentSort.dir = currentSort.dir === "asc" ? "desc" : "asc";
        } else {
          currentSort = { key: key, dir: "asc" };
        }
        renderModelsTable(pollData, computeStats(pollData));
      };
    });

    // Wire retry buttons
    document.querySelectorAll(".retry-model-btn").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var modelId = btn.getAttribute("data-retry-model-id");
        retryModel(modelId, btn);
      });
    });
  }

  // ── 6. Methodology ────────────────────────────────────────

  function renderMethodology(data, stats) {
    var providerCount = Object.keys(stats.providers).length;

    var rows = [];
    rows.push(row("Poll Type", (data.poll_type || "fptp").toUpperCase() + " (First Past the Post) — each model casts one vote, plurality wins"));
    if (data.confidence_threshold) {
      rows.push(row("Confidence Threshold", (data.confidence_threshold * 100).toFixed(1) + "% — poll may terminate early if one option reaches mathematical lock"));
    }
    if (data.max_cost_usd) {
      rows.push(row("Budget Cap", "$" + Number(data.max_cost_usd).toFixed(2) + " maximum spend for this poll run"));
    }
    rows.push(row("Model Diversity", providerCount + " provider" + (providerCount !== 1 ? "s" : "") + " represented, " + data.models_requested + " models queried in parallel"));
    if (data.early_terminated) {
      rows.push(row("Early Termination", "Yes — " + (data.termination_reason || "unknown").replace(/_/g, " ") + ". Remaining roster skipped (" + (data.models_skipped || 0) + " models)."));
    } else {
      rows.push(row("Termination", "Full roster completed (" + data.models_requested + " models dispatched)"));
    }
    rows.push(row("Execution", "All models receive identical prompts and options. Responses are collected in parallel with independent API calls per model. No model sees another model's response."));
    rows.push(row("Tallying", "Votes are tallied after all responses arrive. Each successful model response counts as one vote. Failed or refused responses are excluded from the tally."));

    document.getElementById("methodology-content").innerHTML = rows.join("");

    function row(label, value) {
      return '<div class="flex gap-3 text-xs"><span class="font-semibold text-slate-500 w-36 flex-shrink-0 text-right">' + escapeHtml(label) + '</span><span class="text-slate-700">' + value + '</span></div>';
    }
  }

  // ── 7. Audit Log ──────────────────────────────────────────

  function renderAuditLog(data, stats) {
    var lines = [];
    var t0 = new Date(data.created_at);

    lines.push(auditLine(t0, "INIT", "Poll created. Question: \"" + (data.question || "").substring(0, 80) + (data.question && data.question.length > 80 ? "..." : "") + "\""));
    lines.push(auditLine(t0, "SCOPE", "Options: [" + (data.options || []).map(function (o) { return '"' + o + '"'; }).join(", ") + "]. Type: " + (data.poll_type || "fptp") + "."));
    lines.push(auditLine(t0, "DISPATCH", "Dispatched to " + data.models_requested + " models across " + Object.keys(stats.providers).length + " providers. Budget: $" + Number(data.max_cost_usd || 0).toFixed(2) + "."));

    var tGather = new Date(t0.getTime() + (data.timing?.gather_ms || 0));
    lines.push(auditLine(tGather, "GATHER", "Received " + data.models_succeeded + " valid responses, " + (data.models_failed || 0) + " failures, " + (data.models_skipped || 0) + " skipped."));

    if (data.early_terminated) {
      lines.push(auditLine(tGather, "TERMINATE", "Early termination: " + (data.termination_reason || "unknown").replace(/_/g, " ") + "."));
    }

    var tEnd = new Date(t0.getTime() + (data.timing?.total_ms || 0));
    var outcomeText = data.winning_option ? "Winner: " + data.winning_option + " (" + stats.consensusPct + "% consensus)" : data.is_tie ? "Result: Tie" : "Result: No consensus";
    lines.push(auditLine(tEnd, "RESOLVE", outcomeText + ". Total cost: " + formatCost(stats.totalCost) + "."));

    document.getElementById("audit-log").innerHTML = lines.join("");

    function auditLine(time, tag, text) {
      return '<div class="flex gap-2 leading-relaxed">' +
        '<span class="text-slate-400 flex-shrink-0 w-20 text-right">' + time.toLocaleTimeString() + '</span>' +
        '<span class="font-bold text-primary w-20 flex-shrink-0">[' + tag + ']</span>' +
        '<span class="flex-1">' + escapeHtml(text) + '</span>' +
      '</div>';
    }
  }

  // ── CSV Export ─────────────────────────────────────────────

  function exportCsv() {
    if (!pollData) return;
    var rows = [["model_id", "display_name", "provider", "success", "chosen_option", "latency_ms", "estimated_cost_usd", "error"]];

    (pollData.votes || []).forEach(function (v) {
      var parsed = parseModelId(v.model_id);
      rows.push([
        v.model_id,
        parsed.display,
        parsed.provider,
        v.success ? "true" : "false",
        v.chosen_option || "",
        v.latency_ms || "",
        v.estimated_cost || "",
        v.error || "",
      ]);
    });

    var csv = rows.map(function (r) {
      return r.map(function (cell) {
        var s = String(cell);
        if (s.includes(",") || s.includes('"') || s.includes("\n")) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      }).join(",");
    }).join("\n");

    var blob = new Blob([csv], { type: "text/csv" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = (pollData.poll_id || "poll") + "-votes.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  document.getElementById("btn-export-csv").addEventListener("click", exportCsv);

  // ── Audit Detail Modal ────────────────────────────────────

  function openAuditModal(modelId) {
    var auditModal = document.getElementById("audit-modal");
    if (!auditModal || !pollData) return;
    var vote = (pollData.votes || []).find(function (v) { return v.model_id === modelId; });
    if (!vote) return;

    document.getElementById("audit-modal-model-id").textContent = modelId;
    document.getElementById("audit-modal-prompt").textContent = "User Question: " + pollData.question + "\n\nOptions:\n" + JSON.stringify(pollData.options, null, 2);

    // VoteResult has chosen_option (success) or error (failure), not raw_response/reasoning
    if (vote.success) {
      document.getElementById("audit-modal-response").textContent = "Voted: " + (vote.chosen_option || "(none)") + "\nTransition: " + (vote.transition || "-");
    } else {
      document.getElementById("audit-modal-response").textContent = vote.error || "Unknown error";
    }

    document.getElementById("audit-modal-latency").textContent = vote.latency_ms ? vote.latency_ms + "ms" : "-";
    document.getElementById("audit-modal-tokens").textContent = "- / -";
    document.getElementById("audit-modal-cost").textContent = vote.estimated_cost ? "$" + parseFloat(vote.estimated_cost).toFixed(5) : "$0.00000";

    // Show/hide error section
    var errorSection = document.getElementById("audit-modal-error-section");
    if (vote.error) {
      document.getElementById("audit-modal-error").textContent = vote.error;
      errorSection.classList.remove("hidden");
    } else {
      errorSection.classList.add("hidden");
    }

    document.getElementById("audit-modal-status").innerHTML = vote.success
      ? '<span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">VALID</span>'
      : '<span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">ERROR</span>';

    auditModal.classList.remove("hidden");
  }

  document.getElementById("models-table-body").addEventListener("click", function (e) {
    var row = e.target.closest("tr[data-model-audit-id]");
    if (row) openAuditModal(row.getAttribute("data-model-audit-id"));
  });

  document.querySelectorAll(".close-audit-modal").forEach(function (b) {
    b.addEventListener("click", function () { document.getElementById("audit-modal").classList.add("hidden"); });
  });

  // ── Retry Failed Model ───────────────────────────────────

  async function retryModel(modelId, btn) {
    var originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<svg class="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg>';

    try {
      var res = await fetch("/api/poll/" + encodeURIComponent(resultId) + "/continue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ retry_model_ids: [modelId] }),
      });

      if (res.status === 401) {
        window.location.href = "/api/auth/login?returnTo=" + encodeURIComponent("/result/" + resultId);
        return;
      }

      if (!res.ok) {
        var errData = await res.json();
        throw new Error(errData.error || "Retry failed");
      }

      await loadResult();
    } catch (err) {
      console.error("Retry failed:", err);
      alert("Retry failed: " + err.message);
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }

  // ── Add Models Modal ──────────────────────────────────────

  function wireAddModels(data) {
    var btn = document.getElementById("btn-add-models");
    if (btn) btn.classList.remove("hidden");

    var modal = document.getElementById("add-models-modal");
    var closeBtns = document.querySelectorAll(".close-modal");

    if (btn && modal) {
      btn.addEventListener("click", async function () {
        modal.classList.remove("hidden");
        document.getElementById("modal-models-loading").classList.remove("hidden");
        document.getElementById("modal-models-list").classList.add("hidden");
        document.getElementById("modal-models-none").classList.add("hidden");

        if (!allRegistryModels) {
          try {
            var mRes = await fetch("/api/presets");
            var mData = await mRes.json();
            allRegistryModels = mData.models || [];
          } catch (e) {
            console.error("Failed to load presets", e);
            allRegistryModels = [];
          }
        }

        // Filter out models already in this poll
        var existingVoteIds = (pollData.votes || []).map(function (v) { return v.model_id || ""; });
        var available = allRegistryModels.filter(function (m) {
          var mid = m.modelId || "";
          return !existingVoteIds.some(function (vid) { return vid === mid || vid.includes(mid); });
        });

        document.getElementById("modal-models-loading").classList.add("hidden");

        var listContainer = document.getElementById("modal-models-list");
        if (available.length === 0) {
          document.getElementById("modal-models-none").classList.remove("hidden");
          document.getElementById("confirm-add-models").disabled = true;
          listContainer.innerHTML = "";
        } else {
          document.getElementById("confirm-add-models").disabled = false;
          listContainer.classList.remove("hidden");

          // Group by provider
          var grouped = {};
          available.forEach(function (m) {
            var p = providerLabel(m.publisher || "other");
            if (!grouped[p]) grouped[p] = [];
            grouped[p].push(m);
          });

          var groupsHtml = "";
          Object.keys(grouped).sort().forEach(function (p) {
            groupsHtml += '<div class="mb-4"><h4 class="text-xs font-bold text-slate-800 uppercase tracking-widest mb-2 border-b border-slate-200 pb-1 flex justify-between"><span>' + escapeHtml(p) + '</span><span class="text-[10px] text-slate-400">' + grouped[p].length + '</span></h4><div class="grid grid-cols-1 md:grid-cols-2 gap-2">';
            grouped[p].forEach(function (v) {
              var fullId = v.registryId || v.modelId || "";
              var tagsHtml = v.tags ? ' <span class="text-[9px] text-slate-400">' + escapeHtml(v.tags) + '</span>' : '';
              groupsHtml += '<label class="flex items-center p-3 rounded-lg border border-slate-200 hover:border-primary hover:bg-slate-50 cursor-pointer transition-all text-xs"><input type="checkbox" name="additional_models" value="' + escapeHtml(fullId) + '" class="h-4 w-4 text-primary border-slate-300 rounded flex-shrink-0 mr-2"><div class="flex-1 min-w-0"><div class="font-semibold text-slate-900 truncate">' + escapeHtml(v.specialistId || v.modelId) + tagsHtml + '</div><div class="text-[10px] text-slate-400 font-mono truncate" title="' + escapeHtml(fullId) + '">' + escapeHtml(fullId) + '</div></div></label>';
            });
            groupsHtml += '</div></div>';
          });

          listContainer.innerHTML = groupsHtml;
        }
      });
    }

    closeBtns.forEach(function (b) { b.addEventListener("click", function () { modal.classList.add("hidden"); }); });

    document.getElementById("confirm-add-models").addEventListener("click", async function (e) {
      var checkboxes = document.querySelectorAll('input[name="additional_models"]:checked');
      var selectedIds = Array.from(checkboxes).map(function (c) { return c.value; });

      if (selectedIds.length === 0) {
        alert("Select at least one model.");
        return;
      }

      e.target.disabled = true;
      e.target.textContent = "Running...";

      try {
        var res = await fetch("/api/poll/" + encodeURIComponent(resultId) + "/continue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model_ids: selectedIds }),
        });

        if (!res.ok) {
          var errData = await res.json();
          throw new Error(errData.error || "Failed to continue poll.");
        }

        await loadResult();
        modal.classList.add("hidden");
      } catch (err) {
        console.error(err);
        alert("Error: " + err.message);
      } finally {
        e.target.disabled = false;
        e.target.textContent = "Query Models";
      }
    });
  }

  // ── Init ──────────────────────────────────────────────────
  loadResult();
  checkAuth().then(function () {
    return checkSubscription();
  }).then(function () {
    renderSubscribeButton();
  });
})();
