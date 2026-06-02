import { Hono } from "hono";
import { checkDb } from "../db.js";
import { getAppRelease } from "../lib/app-version.js";

const health = new Hono();

health.get("/api/health", async (c) => {
  const dbOk = await checkDb();
  const release = getAppRelease();
  return c.json({
    status: "ok",
    db: dbOk ? "ok" : "error",
    version: release.version,
    git_commit: release.gitCommit,
    timestamp: new Date().toISOString(),
  });
});

export { health };
