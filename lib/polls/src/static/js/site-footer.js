/**
 * Shared site footer for all Eloquent Poll pages.
 * Mirrors the site-header.js injection pattern.
 * Replace <div id="ep-site-footer-mount"></div> before this script runs.
 */
(function () {
  var mount = document.getElementById("ep-site-footer-mount");
  if (!mount) return;

  var html =
    '<footer class="border-t border-slate-200 dark:border-slate-700 py-12 mt-auto transition-colors duration-300">' +
    '<div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row justify-between items-center">' +
    '<div class="mb-6 md:mb-0">' +
    '<a href="/" class="inline-block"><span class="text-primary font-serif italic text-xl">Eloquent</span><span class="text-slate-900 dark:text-slate-100">Poll</span></a>' +
    '<p class="text-xs mt-2 text-slate-500 dark:text-slate-400">&copy; 2026 Eloquent Analytics. All rights reserved.</p>' +
    '</div>' +
    '<ul class="flex space-x-6 text-sm text-slate-500 dark:text-slate-400">' +
    '<li><a href="/llms.txt" class="hover:text-primary transition-colors font-mono text-xs">llms.txt</a></li>' +
    '<li><a href="/api/docs" class="hover:text-primary transition-colors">API Docs</a></li>' +
    '<li><a href="/privacy" class="hover:text-primary transition-colors">Privacy Policy</a></li>' +
    '<li><a href="/terms" class="hover:text-primary transition-colors">Terms of Service</a></li>' +
    '</ul>' +
    '</div></footer>';

  mount.outerHTML = html;
})();
