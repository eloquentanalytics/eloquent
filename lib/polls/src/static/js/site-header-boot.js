/**
 * Theme, agent/human mode, visitor toast, and auth for pages that use site-header.js.
 * Load after /static/js/site-header.js (header DOM must exist).
 */
(function () {
  "use strict";

  function escapeHtml(str) {
    if (!str) return "";
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // ── Dark Mode ──
  var isForceDark = document.body.classList.contains("force-dark");

  function initTheme() {
    if (isForceDark) return; // dark class set server-side
    var stored = localStorage.getItem("theme");
    if (stored === "dark" || (!stored && window.matchMedia("(prefers-color-scheme: dark)").matches)) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }
  initTheme();

  if (!isForceDark) {
    document.querySelectorAll(".ep-theme-toggle").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var isDark = document.documentElement.classList.toggle("dark");
        localStorage.setItem("theme", isDark ? "dark" : "light");
      });
    });
  }

  // ── Agent Detection ──
  function detectAgent() {
    try {
      if (navigator.webdriver === true) return true;
    } catch (e) {}
    var ua = (navigator.userAgent || "").toLowerCase();
    var botPatterns = [
      "bot",
      "crawler",
      "spider",
      "claudebot",
      "claude-user",
      "gptbot",
      "perplexitybot",
      "anthropic",
      "headlesschrome",
      "googlebot",
    ];
    for (var i = 0; i < botPatterns.length; i++) {
      if (ua.indexOf(botPatterns[i]) !== -1) return true;
    }
    if (!window.chrome && /chrome/i.test(navigator.userAgent)) return true;
    try {
      if (navigator.languages && navigator.languages.length === 0) return true;
    } catch (e) {}
    return false;
  }

  // ── Visitor Mode ──
  var STORAGE_TOAST = "ep-toast-dismissed";

  function applyMode(mode) {
    document.body.classList.remove("mode-agent", "mode-human");
    document.body.classList.add("mode-" + mode);
    var optAgent = document.getElementById("mode-opt-agent");
    var optHuman = document.getElementById("mode-opt-human");
    if (optAgent && optHuman) {
      if (mode === "agent") {
        optAgent.classList.add("active");
        optAgent.setAttribute("aria-checked", "true");
        optHuman.classList.remove("active");
        optHuman.setAttribute("aria-checked", "false");
      } else {
        optHuman.classList.add("active");
        optHuman.setAttribute("aria-checked", "true");
        optAgent.classList.remove("active");
        optAgent.setAttribute("aria-checked", "false");
      }
    }
  }

  function initMode() {
    var serverMode = document.body.dataset.pageMode;
    if (serverMode === "agent" || serverMode === "human") {
      applyMode(serverMode);
      return serverMode;
    }
    return null;
  }

  var currentMode = initMode();
  var isAgent = detectAgent();

  function navigateToMode(newMode) {
    var url = new URL(window.location.href);
    if (newMode === "human") {
      url.searchParams.set("human", "true");
    } else {
      url.searchParams.delete("human");
    }
    // Also clean up legacy ?mode param
    url.searchParams.delete("mode");
    window.location.href = url.toString();
  }

  // Only wire up mode toggle + toast when page has a server-set mode
  if (currentMode) {
    var modeToggle = document.getElementById("mode-toggle");
    if (modeToggle) {
      modeToggle.addEventListener("click", function (e) {
        var opt = e.target.closest("[data-mode-value]");
        if (!opt) return;
        var newMode = opt.getAttribute("data-mode-value");
        if (newMode !== currentMode) {
          navigateToMode(newMode);
        }
      });
    }

    var toast = document.getElementById("visitor-toast");
    var toastSwitch = document.getElementById("visitor-toast-switch");
    var toastDismiss = document.getElementById("visitor-toast-dismiss");

    function showToast() {
      if (toast) toast.classList.add("visible");
    }
    function hideToast() {
      if (toast) toast.classList.remove("visible");
    }

    if (currentMode === "agent" && !isAgent && localStorage.getItem(STORAGE_TOAST) !== "1") {
      setTimeout(showToast, 1000);
    }

    if (toastSwitch) {
      toastSwitch.addEventListener("click", function () {
        navigateToMode("human");
      });
    }
    if (toastDismiss) {
      toastDismiss.addEventListener("click", function () {
        hideToast();
        localStorage.setItem(STORAGE_TOAST, "1");
      });
    }
  }

  function setAuthPanels(desktopHtml, mobileHtml) {
    var d = document.getElementById("auth-links-container");
    var m = document.getElementById("auth-links-container-mobile");
    if (d) d.innerHTML = desktopHtml;
    if (m) m.innerHTML = mobileHtml;
  }

  fetch("/api/auth/me")
    .then(function (res) {
      if (res.ok) {
        return res.json().then(function (me) {
          var email = escapeHtml(me.email || "");
          setAuthPanels(
            '<span class="text-sm font-medium text-slate-800 dark:text-slate-200 hidden lg:inline max-w-[160px] truncate">' +
              email +
              "</span>" +
              '<a href="/dashboard" class="inline-flex items-center px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-full shadow-sm text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary transition-all">Dashboard</a>' +
              '<a href="/api/auth/logout" class="text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors">Sign out</a>',
            '<div class="flex flex-col gap-2">' +
              '<span class="text-sm font-medium text-slate-600 dark:text-slate-300 truncate">' +
              email +
              "</span>" +
              '<a href="/dashboard" class="inline-flex justify-center items-center px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-full shadow-sm text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-sm">Dashboard</a>' +
              '<a href="/api/auth/logout" class="text-center text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 transition-colors">Sign out</a>' +
              "</div>",
          );
        });
      }
      setAuthPanels(
        '<a href="/api/auth/login" class="inline-flex items-center px-4 py-2 border border-transparent rounded-full shadow-sm text-white bg-primary hover:bg-primary-hover text-sm focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary transition-all">Log in</a>',
        '<a href="/api/auth/login" class="inline-flex justify-center items-center w-full px-4 py-2 border border-transparent rounded-full shadow-sm text-white bg-primary hover:bg-primary-hover text-sm">Log in</a>',
      );
    })
    .catch(function () {});
})();
