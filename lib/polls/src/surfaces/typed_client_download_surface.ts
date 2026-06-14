import type { Hono } from "hono";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { createHash } from "crypto";
import type { HonoSurfaceRegistration } from "./registry.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Verbatim TypeScript client source, served as text at /eloquentpoll.ts.
// Stored as a .txt asset so it ships unmodified and is excluded from tsc.
const CLIENT_SOURCE = readFileSync(
  resolve(__dirname, "..", "static", "eloquentpoll.ts.txt"),
  "utf-8",
);

const ETAG = `W/"${createHash("md5").update(CLIENT_SOURCE).digest("hex").slice(0, 16)}"`;

export const typedClientDownloadSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "typed_client_download",
    category: "emerging",
    user_types: ["coding_agent"],
    description:
      "Single-file typed TypeScript client served at /eloquentpoll.ts, ready to drop into a project with no install step",
    user_story:
      "As a coding agent wiring Eloquent Poll into a workbench, I fetch /eloquentpoll.ts and drop it straight into my project so I get typed getHealth/getBalance/estimate/poll/getResult helpers and shared error handling, because a single copy-paste file beats both raw fetch and a package install.",
    artifacts: ["GET /eloquentpoll.ts", "src/static/eloquentpoll.ts.txt"],
    detection_rule: "GET request to /eloquentpoll.ts",
  },
  openapi: {
    "/eloquentpoll.ts": {
      get: {
        operationId: "getTypedClient",
        summary: "Download the typed TypeScript client",
        description:
          "Returns a single-file, dependency-free TypeScript client for Eloquent Poll. Covers getHealth, getBalance, estimate, poll, and getResult with typed request/response shapes and shared error handling. Resolves its API key from ELOQUENT_API_KEY or a repo-root .env.local.",
        tags: ["Developer Tools"],
        responses: {
          "200": {
            description: "TypeScript client source",
            content: { "text/typescript": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/eloquentpoll.ts", (c) => {
      if (c.req.header("if-none-match") === ETAG) {
        return c.body(null, 304);
      }
      c.header("Content-Type", "text/typescript; charset=utf-8");
      c.header("Cache-Control", "public, max-age=3600");
      c.header("ETag", ETAG);
      return c.body(CLIENT_SOURCE);
    });
  },
};