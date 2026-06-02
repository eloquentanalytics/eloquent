import { config } from "../config.js";

/** HTML-escape user-supplied strings for safe embedding in HTML attributes and text. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Tailwind CDN + config `<head>` fragment shared by all server-rendered pages. */
export const TW_HEAD = `<meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="/static/js/tailwind-config.js"></script>
  <link rel="stylesheet" href="/static/css/style.css">`;

export type ViewMode = "agent" | "human";

/** Full HTML document shell with site header, Tailwind, and footer. */
export function pageShell(opts: {
  title: string;
  description: string;
  canonicalPath: string;
  body: string;
  extraHead?: string;
  mode?: ViewMode;
  forceDark?: boolean;
}): string {
  const base = config.APP_BASE_URL.replace(/\/+$/, "");
  const canonicalSuffix = opts.mode === "human"
    ? (opts.canonicalPath.includes("?") ? `${opts.canonicalPath}&human=true` : `${opts.canonicalPath}?human=true`)
    : opts.canonicalPath;
  const canonical = `${base}${canonicalSuffix}`;
  const htmlClass = opts.forceDark ? ' class="dark"' : "";
  const pageModeAttr = opts.mode ? ` data-page-mode="${opts.mode}"` : "";
  const forceDarkClass = opts.forceDark ? " force-dark" : "";
  return `<!DOCTYPE html>
<html lang="en"${htmlClass}>
<head>
  ${TW_HEAD}
  <title>${escapeHtml(opts.title)}</title>
  <meta name="description" content="${escapeHtml(opts.description.slice(0, 300))}">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  ${opts.extraHead ?? ""}
</head>
<body class="bg-slate-50 dark:bg-slate-900 font-sans text-slate-900 dark:text-slate-100 min-h-screen antialiased flex flex-col transition-colors duration-300${forceDarkClass}"${pageModeAttr}>
  <div id="ep-site-header-mount"></div>
  <script src="/static/js/site-header.js"></script>
  <script src="/static/js/site-header-boot.js"></script>
  ${opts.body}
  <div id="ep-site-footer-mount"></div>
  <script src="/static/js/site-footer.js"></script>
</body>
</html>`;
}

/** Build an HTML Response with Content-Type and optional extra headers. */
export function htmlResponse(html: string, status = 200, headers?: Record<string, string>): Response {
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
  });
}
