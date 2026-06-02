// Landing page client-side JS (header/theme/mode/auth: site-header-boot.js)
(function () {
  /** Floor to a conservative headline number, then append "+" (e.g. 9986 → "9.9K+", 417 → "417+"). */
  function formatRegistryCountPlus(n) {
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "—";
    var x = Math.floor(n);
    if (x < 1000) return String(x) + "+";
    if (x < 1e6) {
      var k = Math.floor(x / 100) / 10;
      var s = k % 1 === 0 ? String(k) : k.toFixed(1);
      return s + "K+";
    }
    var m = Math.floor(x / 100000) / 10;
    var sm = m % 1 === 0 ? String(m) : m.toFixed(1);
    return sm + "M+";
  }

  function applyRegistryStats(data) {
    if (!data || !data.ok || !data.models_display || !data.variants_display) return;
    document.querySelectorAll(".registry-model-k").forEach(function (el) {
      el.textContent = data.models_display;
    });
    document.querySelectorAll(".registry-variant-k").forEach(function (el) {
      el.textContent = data.variants_display;
    });
    document.querySelectorAll(".registry-stats-fallback").forEach(function (el) {
      el.classList.add("hidden");
    });
    document.querySelectorAll(".registry-stats-live").forEach(function (el) {
      el.classList.remove("hidden");
    });
  }

  fetch("/api/models")
    .then(function (r) {
      if (!r.ok) return null;
      return r.json();
    })
    .then(function (data) {
      if (!data || data.error || typeof data.model_count !== "number") return;
      var variantTotal =
        typeof data.count === "number"
          ? data.count
          : Array.isArray(data.variants)
            ? data.variants.length
            : 0;
      // Prefer curated registry count (tagged models usable in polls)
      var displayModelCount = typeof data.registry_model_count === "number"
        ? data.registry_model_count
        : data.model_count;
      applyRegistryStats({
        ok: true,
        models_display: formatRegistryCountPlus(displayModelCount),
        variants_display: formatRegistryCountPlus(variantTotal),
      });
    })
    .catch(function () {});

  function escapeHtml(str) {
    if (!str) return "";
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // ── Dev Login ──
  fetch("/dev-login", { method: "HEAD", redirect: "manual" })
    .then(function (r) {
      if (r.status !== 403) {
        var btn = document.getElementById("dev-login-btn");
        if (btn) btn.style.display = "inline-flex";
      }
    })
    .catch(function () {});

  // ── Live Feed ──
  fetch("/api/results/recent")
    .then(function (r) {
      return r.json();
    })
    .then(function (results) {
      var list = document.getElementById("feed-list");
      if (!results.length) {
        list.innerHTML =
          '<p class="text-center text-slate-500 dark:text-slate-400 py-6">No recent polls yet.</p>';
        return;
      }
      list.innerHTML = results
        .map(function (r) {
          var badge = "";
          if (r.winningOption) {
            badge =
              '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300">' +
              escapeHtml(r.winningOption) +
              "</span>";
          } else if (r.isTie) {
            badge =
              '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">Tie</span>';
          } else {
            badge =
              '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-300">No votes</span>';
          }
          var label = r.question || r.resultId;
          if (label.length > 80) label = label.substring(0, 77) + "...";
          return (
            '<a href="/result/' +
            r.resultId +
            '" class="flex items-center justify-between p-4 mb-3 border border-slate-200 dark:border-slate-700 rounded-2xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors bg-white dark:bg-slate-800/50 shadow-sm">' +
            '<span class="flex-1 mr-4 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium text-slate-800 dark:text-slate-200">' +
            escapeHtml(label) +
            "</span>" +
            '<span class="flex items-center space-x-2 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400">' +
            badge +
            "</span>" +
            "</a>"
          );
        })
        .join("");
    })
    .catch(function () {
      document.getElementById("feed-list").innerHTML =
        '<p class="text-center text-slate-500 dark:text-slate-400 py-6">Unable to load recent polls.</p>';
    });

  // ── Surfaces catalog (GET /api/surfaces — same registry as server) ──
  if (typeof EloquentPollSurfacesCatalog !== "undefined" && document.getElementById("landing-surfaces-container")) {
    EloquentPollSurfacesCatalog.mount({
      loadingId: "landing-surfaces-loading",
      errorId: "landing-surfaces-error",
      containerId: "landing-surfaces-container",
      countSelectors: ["[data-landing-surface-count]"],
      compact: true,
    });
  }
})();
