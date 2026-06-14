import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { config, allowedOrigins } from "./config.js";
import { health } from "./routes/health.js";
import { poll } from "./routes/poll.js";
import { results } from "./routes/results.js";
import { mcp } from "./routes/mcp.js";
import { openapi } from "./routes/openapi.js";
import { llms } from "./routes/llms.js";
import { models } from "./routes/models.js";
import { generateOptions } from "./routes/generate-options.js";
import { subscriptions } from "./routes/subscriptions.js";
import { log as logRoute } from "./routes/log.js";
import { oidc } from "./lib/auth-instances.js";
import { bodyLimit } from "hono/body-limit";
import { globalRateLimit, authRateLimit, mcpRateLimit } from "./middleware/rate-limit.js";
import { installHonoLogging } from "eloquentsurfaces/hono";
import type { SurfacesConfig } from "eloquentsurfaces";
import { log } from "./lib/logger.js";
import "./surfaces/index.js";
import { mountAllSurfaces } from "./surfaces/registry.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = new Hono();

// Structured request logging → pino → stdout → Docker journald. One call:
//   - mounts requestLogger middleware (one http_request line per request,
//     stamps X-Request-Id and honors inbound X-Request-Id when an upstream
//     service propagates correlation).
//   - binds the logger as the surfaces default-sink so surface_activation
//     events route through the same pino instance.
installHonoLogging(app, log);

// Security headers — use relaxed CSP for /api/docs (Swagger UI loads from CDN)
const baseHeaders = {
  xContentTypeOptions: "nosniff" as const,
  xFrameOptions: "DENY" as const,
  xXssProtection: "1; mode=block",
  referrerPolicy: "strict-origin-when-cross-origin" as const,
  strictTransportSecurity: config.NODE_ENV !== "development" ? "max-age=31536000; includeSubDomains" : undefined,
  permissionsPolicy: {
    camera: [] as string[],
    microphone: [] as string[],
    geolocation: [] as string[],
  },
};
const strictHeaders = secureHeaders({
  ...baseHeaders,
  contentSecurityPolicy: config.NODE_ENV !== "development" ? {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.tailwindcss.com"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"],
    imgSrc: ["'self'", "data:", "https:"],
    connectSrc: ["'self'"],
  } : undefined,
});
const docsHeaders = secureHeaders({
  ...baseHeaders,
  contentSecurityPolicy: config.NODE_ENV !== "development" ? {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
    imgSrc: ["'self'", "data:", "https:"],
    connectSrc: ["'self'"],
  } : undefined,
});
app.use("*", (c, next) => {
  if (c.req.path === "/api/docs") return docsHeaders(c, next);
  return strictHeaders(c, next);
});

// CORS for API routes — supports multiple origins (www.eloquentpolls.com + polls.eloquentanalytics.com)
app.use("/api/*", async (c, next) => {
  const origin = c.req.header("Origin") || "";
  if (allowedOrigins.has(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Payment");
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  } else if (!origin) {
    // No Origin header (same-origin requests, curl, etc.) — allow with canonical origin
    c.header("Access-Control-Allow-Origin", config.APP_BASE_URL);
    c.header("Access-Control-Allow-Credentials", "true");
  }
  if (c.req.method === "OPTIONS") {
    return c.body(null, 204);
  }
  await next();
});

// Reject oversized JSON bodies on API routes (webhooks use raw text; limit still applies via Content-Length)
app.use(
  "/api/*",
  bodyLimit({
    maxSize: 128 * 1024,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  }),
);

// Global error handler — structured JSON with request_id for correlation
app.onError((err, c) => {
  const rid = c.get("requestId") || "unknown";
  log.error({ err, request_id: rid }, "request_error");
  return c.json({ error: "Internal server error" }, 500);
});

// Rate limiting
app.use("/api/*", globalRateLimit);
app.use("/api/auth/login", authRateLimit);
app.use("/api/mcp", mcpRateLimit);

// Neutral surfaces config threaded into every surface's MountContext (debulk_4
// #2; SPEC §7a). The current Hono-coupled modules ignore it; it is wired now so
// the later module port can read cfg.baseUrl instead of polls' config singleton.
const surfacesConfig: SurfacesConfig = {
  serviceName: "Eloquent Poll",
  baseUrl: config.APP_BASE_URL,
  humanAppPath: "/app",
};

// Mount all registered interaction surfaces (before API routes so middleware applies)
mountAllSurfaces(app, surfacesConfig);

// API Routes
app.route("/", health);
// OIDC login/callback/logout/me + e2e routes (eloquentsurfaces/auth, SPEC §1.4).
app.route("/", oidc.routes);
app.route("/", poll);
app.route("/", results);
app.route("/", mcp);
app.route("/", openapi);
app.route("/", llms);
app.route("/", models);
app.route("/", generateOptions);
app.route("/", subscriptions);
app.route("/", logRoute);

// Static files
app.use("/static/*", serveStatic({ root: "src/" }));

// Page routes
function servePage(filename: string) {
  const html = readFileSync(resolve(__dirname, "static", filename), "utf-8");
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

app.get("/", () => servePage("index.html"));
app.get("/dashboard", async (c) => {
  const session = await oidc.getSession(c);
  if (!session) return c.redirect("/api/auth/login");
  return servePage("dashboard.html");
});

app.get("/result/:id", () => servePage("result.html"));

app.get("/pricing", () => servePage("pricing.html"));

app.get("/surfaces", () => servePage("surfaces.html"));

export { app };
