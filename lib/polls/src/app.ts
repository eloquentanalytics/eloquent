import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { config, allowedOrigins } from "./config.js";
import { health } from "./routes/health.js";
import { auth } from "./routes/auth.js";
import { poll } from "./routes/poll.js";
import { results } from "./routes/results.js";
import { webhooks } from "./routes/webhooks.js";
import { internal } from "./routes/internal.js";
import { mcp } from "./routes/mcp.js";
import { keys } from "./routes/keys.js";
import { openapi } from "./routes/openapi.js";
import { llms } from "./routes/llms.js";
import { models } from "./routes/models.js";
import { generateOptions } from "./routes/generate-options.js";
import { subscriptions } from "./routes/subscriptions.js";
import { log } from "./routes/log.js";
import { getAuthenticatedUser } from "./lib/auth.js";
import { bodyLimit } from "hono/body-limit";
import { globalRateLimit, authRateLimit, webhookRateLimit, mcpRateLimit } from "./middleware/rate-limit.js";
import { axiomLogger } from "./middleware/axiom.js";
import { generateRequestId } from "./lib/surface-events.js";
import "./surfaces/index.js";
import { mountAllSurfaces } from "./surfaces/registry.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = new Hono();

// Global request ID — assigned before anything else so all routes are correlatable
app.use("*", async (c, next) => {
  const requestId = generateRequestId();
  c.set("requestId", requestId);
  c.header("X-Request-Id", requestId);
  await next();
});

// Structured request logging → Axiom (batched, non-blocking)
app.use("*", axiomLogger);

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
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "error",
    request_id: rid,
    error: err.message,
    stack: err.stack,
  }));
  return c.json({ error: "Internal server error" }, 500);
});

// Rate limiting
app.use("/api/*", globalRateLimit);
app.use("/api/auth/login", authRateLimit);
app.use("/api/webhooks/*", webhookRateLimit);
app.use("/api/mcp", mcpRateLimit);

// Mount all registered interaction surfaces (before API routes so middleware applies)
mountAllSurfaces(app);

// API Routes
app.route("/", health);
app.route("/", auth);
app.route("/", poll);
app.route("/", results);
app.route("/", webhooks);
app.route("/", internal);
app.route("/", mcp);
app.route("/", keys);
app.route("/", openapi);
app.route("/", llms);
app.route("/", models);
app.route("/", generateOptions);
app.route("/", subscriptions);
app.route("/", log);

// Static files
app.use("/static/*", serveStatic({ root: "src/" }));

// Page routes
function servePage(filename: string) {
  const html = readFileSync(resolve(__dirname, "static", filename), "utf-8");
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

app.get("/", () => servePage("index.html"));
app.get("/dashboard", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.redirect("/api/auth/login");
  return servePage("dashboard.html");
});

app.get("/result/:id", () => servePage("result.html"));

app.get("/pricing", () => servePage("pricing.html"));

app.get("/surfaces", () => servePage("surfaces.html"));

export { app };
