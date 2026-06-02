/**
 * Fetches GET /api/surfaces and renders grouped surfaces (standard / emerging / speculative).
 * /surfaces: full cards + category blurbs (body.mode-agent vs body.mode-human).
 * Home: pass compact: true for a dense index (names as pills; detail on /surfaces).
 */
(function (global) {
  "use strict";

  var CATEGORY_ORDER = ["standard", "emerging", "speculative"];

  var CATEGORIES = {
    standard: {
      label: "Standard",
      agent: {
        description:
          "The core ways to run a poll. POST a question with options, get back a tally and a winner. These are the surfaces you are most likely to use — REST, MCP, CLI, SDK.",
      },
      human: {
        description:
          "The primary ways your agent runs a poll. It sends a question with options and gets back a structured result — winner, vote tallies, confidence score. REST, MCP, CLI, and SDK all do the same thing.",
      },
      color: "emerald",
    },
    emerging: {
      label: "Emerging",
      agent: {
        description:
          "Surfaces that help you poll smarter — estimate what a poll will cost before you run it, stream vote tallies as they arrive, recover from errors without bothering your user, and discover this service automatically.",
      },
      human: {
        description:
          "Surfaces that help your agent poll smarter. It can estimate costs before spending, watch votes stream in live, recover from errors on its own, and discover the service without you configuring anything.",
      },
      color: "blue",
    },
    speculative: {
      label: "Speculative",
      agent: {
        description:
          "Experimental surfaces. Report back whether the poll result was actually useful, choose a behavioral profile instead of configuring individual parameters, or export your polling workflow as a composable graph.",
      },
      human: {
        description:
          "Forward-looking surfaces. Your agent can report whether poll results led to good outcomes, pick a preset behavioral profile instead of tuning parameters, or wire polls into larger automated workflows.",
      },
      color: "violet",
    },
  };

  function escapeHtml(str) {
    if (!str) return "";
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  /** Known tokens in pattern_id → display (rest become Title Case). */
  var TITLE_ACRONYMS = {
    api: "API",
    a2a: "A2A",
    cli: "CLI",
    fptp: "FPTP",
    http: "HTTP",
    json: "JSON",
    llm: "LLM",
    mcp: "MCP",
    rest: "REST",
    rpc: "RPC",
    sdk: "SDK",
    seo: "SEO",
    siwe: "SIWE",
    ui: "UI",
    url: "URL",
    x402: "x402",
  };

  function patternIdToDisplayTitle(patternId) {
    if (!patternId) return "";
    return String(patternId)
      .split("_")
      .map(function (part) {
        if (!part) return "";
        var lower = part.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(TITLE_ACRONYMS, lower)) {
          return TITLE_ACRONYMS[lower];
        }
        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      })
      .filter(function (w) {
        return w.length > 0;
      })
      .join(" ");
  }

  function colorClasses(color, type) {
    var map = {
      emerald: {
        badge: "bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300",
        dot: "bg-emerald-500",
      },
      blue: {
        badge: "bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300",
        dot: "bg-blue-500",
      },
      violet: {
        badge: "bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300",
        dot: "bg-violet-500",
      },
    };
    return (map[color] || map.blue)[type] || "";
  }

  function userTypeLabel(t) {
    if (t === "human") return "Human";
    if (t === "coding_agent") return "Coding agent";
    if (t === "browser_agent") return "Browser agent";
    return t;
  }

  /** Distinct badge colors so humans vs IDE agents vs browser automation scan quickly. */
  function userTypeChipClass(t) {
    if (t === "human") {
      return "bg-amber-100 dark:bg-amber-950/45 text-amber-950 dark:text-amber-100 border border-amber-300/80 dark:border-amber-700/60";
    }
    if (t === "coding_agent") {
      return "bg-cyan-100 dark:bg-cyan-950/45 text-cyan-950 dark:text-cyan-100 border border-cyan-300/80 dark:border-cyan-700/60";
    }
    if (t === "browser_agent") {
      return "bg-fuchsia-100 dark:bg-fuchsia-950/45 text-fuchsia-950 dark:text-fuchsia-100 border border-fuchsia-300/80 dark:border-fuchsia-700/60";
    }
    return "bg-slate-100 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-600";
  }

  function userStoryBoxClass(categoryColor) {
    var accents = {
      emerald: "border-l-emerald-500 dark:border-l-emerald-400",
      blue: "border-l-blue-500 dark:border-l-blue-400",
      violet: "border-l-violet-500 dark:border-l-violet-400",
    };
    var accent = accents[categoryColor] || "border-l-slate-400 dark:border-l-slate-500";
    return (
      "rounded-xl border border-slate-200 dark:border-slate-600/70 border-l-4 pl-3 pr-3 py-2.5 mb-3 " +
      accent +
      " bg-slate-50/95 dark:bg-slate-900/45"
    );
  }

  function categoryAccentBorderL(categoryColor) {
    var accents = {
      emerald: "border-l-emerald-500 dark:border-l-emerald-400",
      blue: "border-l-blue-500 dark:border-l-blue-400",
      violet: "border-l-violet-500 dark:border-l-violet-400",
    };
    return accents[categoryColor] || "border-l-slate-400 dark:border-l-slate-500";
  }

  /**
   * @param {HTMLElement} container
   * @param {object[]} surfaces
   * @param {{ footerUserStory?: boolean }} [opts] - /surfaces only: footer shows formatted user_story instead of detection_rule
   */
  function renderSurfaces(container, surfaces, opts) {
    opts = opts || {};
    var footerUserStory = !!opts.footerUserStory;
    var grouped = {};
    CATEGORY_ORDER.forEach(function (cat) {
      grouped[cat] = [];
    });
    surfaces.forEach(function (s) {
      if (grouped[s.category]) grouped[s.category].push(s);
      else grouped.standard.push(s);
    });

    var html = "";
    CATEGORY_ORDER.forEach(function (catKey) {
      var items = grouped[catKey];
      if (!items.length) return;
      var cat = CATEGORIES[catKey];

      html += '<section class="mb-16">';

      html += '<div data-mode="agent">';
      html += '<div class="flex items-center gap-4 mb-2">';
      html += '<div class="w-3 h-3 rounded-full ' + colorClasses(cat.color, "dot") + '"></div>';
      html += '<h3 class="text-2xl font-serif text-slate-900 dark:text-slate-100">' + escapeHtml(cat.label) + "</h3>";
      html +=
        '<span class="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ' +
        colorClasses(cat.color, "badge") +
        '">' +
        items.length +
        " surfaces</span>";
      html += "</div>";
      html +=
        '<p class="text-sm text-slate-500 dark:text-slate-400 mb-8 ml-7">' + escapeHtml(cat.agent.description) + "</p>";
      html += "</div>";

      html += '<div data-mode="human">';
      html += '<div class="flex items-center gap-4 mb-2">';
      html += '<div class="w-3 h-3 rounded-full ' + colorClasses(cat.color, "dot") + '"></div>';
      html += '<h3 class="text-2xl font-serif text-slate-900 dark:text-slate-100">' + escapeHtml(cat.label) + "</h3>";
      html +=
        '<span class="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ' +
        colorClasses(cat.color, "badge") +
        '">' +
        items.length +
        " surfaces</span>";
      html += "</div>";
      html +=
        '<p class="text-sm text-slate-500 dark:text-slate-400 mb-8 ml-7">' + escapeHtml(cat.human.description) + "</p>";
      html += "</div>";

      html += '<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">';
      items.forEach(function (s) {
        html += '<div class="bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm p-6 flex flex-col">';
        html +=
          '<h4 class="font-bold text-slate-800 dark:text-slate-100 mb-2 font-serif text-base tracking-tight">' +
          escapeHtml(patternIdToDisplayTitle(s.pattern_id)) +
          "</h4>";
        html +=
          '<p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-3 flex-grow">' +
          escapeHtml(s.description) +
          "</p>";
        if (s.user_types && s.user_types.length) {
          html += '<div class="flex flex-wrap gap-1.5 mb-3">';
          s.user_types.forEach(function (ut) {
            html +=
              '<span class="inline-block text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-md ' +
              userTypeChipClass(ut) +
              '">' +
              escapeHtml(userTypeLabel(ut)) +
              "</span>";
          });
          html += "</div>";
        }
        if (s.user_story && !footerUserStory) {
          html += '<div class="' + userStoryBoxClass(cat.color) + '">';
          html +=
            '<p class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">User story</p>';
          html +=
            '<p class="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">' +
            escapeHtml(s.user_story) +
            "</p>";
          html += "</div>";
        }
        if (s.artifacts && s.artifacts.length) {
          html += '<div class="flex flex-wrap gap-1.5 mb-3">';
          s.artifacts.forEach(function (a) {
            html +=
              '<span class="inline-block text-xs font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300">' +
              escapeHtml(a) +
              "</span>";
          });
          html += "</div>";
        }
        if (footerUserStory && s.user_story) {
          html += '<div class="mt-auto pt-4 border-t border-slate-100 dark:border-slate-700">';
          html +=
            '<p class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">User story</p>';
          html +=
            '<blockquote class="m-0 text-sm leading-relaxed text-slate-700 dark:text-slate-200 pl-3.5 pr-2 py-2 border-l-4 ' +
            categoryAccentBorderL(cat.color) +
            ' bg-slate-50/90 dark:bg-slate-900/40 rounded-r-lg font-serif italic">' +
            escapeHtml(s.user_story) +
            "</blockquote>";
          html += "</div>";
        } else if (footerUserStory && s.detection_rule) {
          html +=
            '<p class="text-xs text-slate-400 dark:text-slate-500 leading-relaxed mt-auto pt-3 border-t border-slate-100 dark:border-slate-700">' +
            escapeHtml(s.detection_rule) +
            "</p>";
        } else if (!footerUserStory && s.detection_rule) {
          html +=
            '<p class="text-xs text-slate-400 dark:text-slate-500 leading-relaxed mt-auto pt-3 border-t border-slate-100 dark:border-slate-700">' +
            escapeHtml(s.detection_rule) +
            "</p>";
        }
        html += "</div>";
      });
      html += "</div>";
      html += "</section>";
    });

    container.innerHTML = html;
  }

  /**
   * Dense landing summary: category headers + pattern names as small links to /surfaces.
   * @param {HTMLElement} container
   * @param {object[]} surfaces
   */
  function renderSurfacesCompact(container, surfaces) {
    var grouped = {};
    CATEGORY_ORDER.forEach(function (cat) {
      grouped[cat] = [];
    });
    surfaces.forEach(function (s) {
      if (grouped[s.category]) grouped[s.category].push(s);
      else grouped.standard.push(s);
    });

    var html = "";
    CATEGORY_ORDER.forEach(function (catKey) {
      var items = grouped[catKey];
      if (!items.length) return;
      var cat = CATEGORIES[catKey];
      html += '<section class="mb-8 last:mb-0">';
      html += '<div class="flex flex-wrap items-center gap-3 mb-3">';
      html += '<div class="w-2.5 h-2.5 rounded-full shrink-0 ' + colorClasses(cat.color, "dot") + '"></div>';
      html +=
        '<h4 class="text-base font-serif font-semibold text-slate-900 dark:text-slate-100">' +
        escapeHtml(cat.label) +
        "</h4>";
      html +=
        '<span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ' +
        colorClasses(cat.color, "badge") +
        '">' +
        items.length +
        "</span>";
      html += "</div>";
      html += '<div class="flex flex-wrap gap-2 sm:pl-5">';
      items.forEach(function (s) {
        var label = patternIdToDisplayTitle(s.pattern_id);
        html +=
          '<a href="/surfaces" class="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-50/80 dark:bg-slate-900/40 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-primary/50 hover:bg-white dark:hover:bg-slate-800 transition-colors" title="' +
          escapeHtml(s.pattern_id) +
          '">' +
          escapeHtml(label) +
          "</a>";
      });
      html += "</div>";
      html += "</section>";
    });

    container.innerHTML = html;
  }

  function updateCountSelectors(selectors, n) {
    if (!selectors || !selectors.length) return;
    var text = String(n);
    selectors.forEach(function (sel) {
      if (typeof sel !== "string") {
        if (sel) sel.textContent = text;
        return;
      }
      document.querySelectorAll(sel).forEach(function (el) {
        el.textContent = text;
      });
    });
  }

  /**
   * @param {object} opts
   * @param {string} opts.loadingId
   * @param {string} opts.errorId
   * @param {string} opts.containerId
   * @param {string[]} [opts.countSelectors] - e.g. ['[data-landing-surface-count]']
   * @param {boolean} [opts.compact] - landing: dense index instead of full cards
   */
  function mount(opts) {
    var loading = document.getElementById(opts.loadingId);
    var errorEl = document.getElementById(opts.errorId);
    var container = document.getElementById(opts.containerId);
    if (!container) return;

    var renderOpts = { footerUserStory: !!opts.footerUserStory, compact: !!opts.compact };

    if (loading) loading.classList.remove("hidden");
    if (errorEl) errorEl.classList.add("hidden");
    container.classList.add("hidden");

    fetch("/api/surfaces")
      .then(function (r) {
        if (!r.ok) throw new Error("bad status");
        return r.json();
      })
      .then(function (data) {
        if (!Array.isArray(data)) throw new Error("not an array");
        if (loading) loading.classList.add("hidden");
        if (errorEl) errorEl.classList.add("hidden");
        container.classList.remove("hidden");
        if (renderOpts.compact) {
          renderSurfacesCompact(container, data);
        } else {
          renderSurfaces(container, data, renderOpts);
        }
        updateCountSelectors(opts.countSelectors, data.length);
      })
      .catch(function () {
        if (loading) loading.classList.add("hidden");
        if (errorEl) errorEl.classList.remove("hidden");
      });
  }

  global.EloquentPollSurfacesCatalog = {
    mount: mount,
    renderSurfaces: renderSurfaces,
    renderSurfacesCompact: renderSurfacesCompact,
  };
})(typeof window !== "undefined" ? window : this);
