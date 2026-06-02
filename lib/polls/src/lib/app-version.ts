import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface AppRelease {
  /** Semantic release from package.json — bump when you need to confirm a deploy. */
  version: string;
  /** Short git SHA when running on Render (RENDER_GIT_COMMIT) or CI (GIT_COMMIT). */
  gitCommit: string | null;
}

let cachedVersion: string | null = null;

function readPackageVersion(): string {
  if (cachedVersion) return cachedVersion;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const raw = readFileSync(join(root, "package.json"), "utf8");
  const pkg = JSON.parse(raw) as { version?: string };
  cachedVersion = typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
  return cachedVersion;
}

export function getAppRelease(): AppRelease {
  const full =
    process.env.RENDER_GIT_COMMIT ??
    process.env.GIT_COMMIT ??
    process.env.COMMIT_REF ??
    "";
  const gitCommit = full.length >= 7 ? full.slice(0, 7) : full.length > 0 ? full : null;
  return {
    version: readPackageVersion(),
    gitCommit,
  };
}
