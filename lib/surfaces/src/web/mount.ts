/**
 * resolveSurfacesDistributionDirs — locates the prebuilt agent + human
 * distribution directories that ship with the compiled service.
 *
 * The build step copies src/web/agent and src/web/human into dist/web/. At
 * runtime we resolve the dirs relative to this module so the same code works
 * from both the source tree (vitest, tsx) and the compiled dist.
 *
 * Static-asset serving is wired by createSurfacesApp via mountDistributionAssets
 * (from src/adapters/static.ts); this module only resolves the paths.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DistributionDirs } from "../adapters/static.js";

export function resolveSurfacesDistributionDirs(): DistributionDirs | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const agentDir = join(here, "agent");
  const humanDir = join(here, "human");
  const out: DistributionDirs = {};
  if (existsSync(join(agentDir, "index.html"))) out.agent = agentDir;
  if (existsSync(join(humanDir, "index.html"))) out.human = humanDir;
  return out.agent || out.human ? out : undefined;
}
