/**
 * Shared site header: Polls, Surfaces, Models, llms.txt, agent/human toggle, theme, auth.
 * Mobile: only logo + agent/human + hamburger; nav links, theme, and auth live in the drawer.
 * Replace <div id="ep-site-header-mount"></div> before this script runs.
 */
(function () {
  var mount = document.getElementById("ep-site-header-mount");
  if (!mount) return;

  var path = (window.location.pathname || "/").replace(/\/+$/, "") || "/";
  var onSurfaces = path === "/surfaces";
  var onModels = path === "/models" || path.indexOf("/models/") === 0;
  var onPolls = path === "/dashboard";
  var onLlms = path === "/llms.txt";

  function navLinkClass(isActive) {
    var base =
      "hover:text-primary transition-colors py-2 md:py-0 rounded-md md:rounded-none px-2 md:px-0 -mx-2 md:mx-0";
    return isActive ? base + " text-primary font-semibold" : base + " text-slate-600 dark:text-slate-300";
  }

  function navLinkLi(href, label, isActive, extraClass) {
    extraClass = extraClass || "";
    return (
      '<li><a href="' +
      href +
      '" class="' +
      navLinkClass(isActive) +
      " " +
      extraClass +
      '"' +
      (isActive ? ' aria-current="page"' : "") +
      ">" +
      label +
      "</a></li>"
    );
  }

  var hasPageMode = !!document.body.dataset.pageMode;
  var isForceDark = document.body.classList.contains("force-dark");

  // Mode toggle + visitor toast: only on pages with data-page-mode
  var modeToggleHtml = "";
  if (hasPageMode) {
    modeToggleHtml =
      '<div class="relative flex items-center">' +
      '<div id="mode-toggle" class="mode-toggle" role="radiogroup" aria-label="Visitor mode">' +
      '<span id="mode-opt-agent" class="mode-toggle-option active" role="radio" aria-checked="true" tabindex="0" data-mode-value="agent">' +
      '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>Agent</span>' +
      '<span id="mode-opt-human" class="mode-toggle-option" role="radio" aria-checked="false" tabindex="0" data-mode-value="human">' +
      '<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>Human</span></div>' +
      '<div id="visitor-toast" class="visitor-toast" role="alert" aria-live="polite">' +
      '<div class="visitor-toast-arrow"></div>' +
      '<div class="visitor-toast-body"><strong>Human?</strong> Click <span id="visitor-toast-switch" class="visitor-toast-switch">Human</span> above to see this page your way</div>' +
      '<button type="button" id="visitor-toast-dismiss" class="visitor-toast-dismiss" aria-label="Dismiss">&times;</button></div></div>';
  }

  // Theme toggle: skip when force-dark (dark mode is server-locked)
  var themeBtn = "";
  var themeBtnMobile = "";
  if (!isForceDark) {
    themeBtn =
      '<button type="button" class="ep-theme-toggle theme-toggle hidden md:inline-flex" aria-label="Toggle dark mode" title="Toggle dark mode">' +
      '<svg class="icon-sun" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"/></svg>' +
      '<svg class="icon-moon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/></svg></button>';
    themeBtnMobile =
      '<div class="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between md:hidden">' +
      '<span class="text-xs font-medium text-slate-500 dark:text-slate-400">Dark mode</span>' +
      '<button type="button" class="ep-theme-toggle theme-toggle" aria-label="Toggle dark mode" title="Toggle dark mode">' +
      '<svg class="icon-sun" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"/></svg>' +
      '<svg class="icon-moon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/></svg></button></div>';
  }

  var html =
    '<header class="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 shadow-sm z-50 sticky top-0 transition-colors duration-300">' +
    '<div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between gap-3">' +
    '<a href="/" class="text-xl font-bold text-slate-800 dark:text-slate-100 flex items-center space-x-2 shrink-0 min-w-0" title="Eloquent Poll Homepage">' +
    '<span class="text-primary font-serif italic text-2xl">Eloquent</span><span>Poll</span></a>' +
    '<nav id="desktop-nav" class="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-medium" aria-label="Main navigation">' +
    "<ul class=\"flex items-center gap-5 lg:gap-6\">" +
    navLinkLi("/dashboard", "Polls", onPolls) +
    navLinkLi("/surfaces", "Surfaces", onSurfaces) +
    navLinkLi("/models", "Models", onModels) +
    navLinkLi(
      "/llms.txt",
      "llms.txt",
      onLlms,
      "font-mono text-xs bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded",
    ) +
    "</ul></nav>" +
    '<div class="flex items-center gap-2 sm:gap-3 shrink-0">' +
    modeToggleHtml +
    themeBtn +
    '<div id="auth-links-container" class="hidden md:flex flex-wrap items-center justify-end gap-2 lg:gap-3"></div>' +
    '<button id="mobile-menu-button" type="button" class="md:hidden text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-primary rounded-md p-2 -mr-1" aria-expanded="false" aria-controls="main-nav-mobile" aria-label="Open menu">' +
    '<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path id="menu-icon-path" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"></path></svg></button>' +
    "</div></div>" +
    '<div id="main-nav-mobile" class="hidden md:!hidden border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-4">' +
    '<nav aria-label="Mobile navigation">' +
    '<ul class="flex flex-col gap-1 text-sm font-medium">' +
    navLinkLi("/dashboard", "Polls", onPolls, "block") +
    navLinkLi("/surfaces", "Surfaces", onSurfaces, "block") +
    navLinkLi("/models", "Models", onModels, "block") +
    navLinkLi(
      "/llms.txt",
      "llms.txt",
      onLlms,
      "block font-mono text-xs bg-slate-100 dark:bg-slate-800 px-2 py-2 rounded w-fit",
    ) +
    "</ul>" +
    themeBtnMobile +
    '<div id="auth-links-container-mobile" class="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700"></div>' +
    "</nav></div></header>";

  mount.outerHTML = html;

  var btn = document.getElementById("mobile-menu-button");
  var nav = document.getElementById("main-nav-mobile");
  var iconPath = document.getElementById("menu-icon-path");
  if (btn && nav && iconPath) {
    function setMenuOpen(open) {
      if (open) {
        nav.classList.remove("hidden");
        btn.setAttribute("aria-expanded", "true");
        iconPath.setAttribute("d", "M6 18L18 6M6 6l12 12");
      } else {
        nav.classList.add("hidden");
        btn.setAttribute("aria-expanded", "false");
        iconPath.setAttribute("d", "M4 6h16M4 12h16M4 18h16");
      }
    }

    btn.addEventListener("click", function () {
      var open = nav.classList.contains("hidden");
      setMenuOpen(open);
    });

    window.addEventListener("resize", function () {
      if (window.matchMedia("(min-width: 768px)").matches) {
        setMenuOpen(false);
      }
    });

    nav.querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", function () {
        setMenuOpen(false);
      });
    });
  }
})();
