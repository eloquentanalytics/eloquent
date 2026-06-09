/**
 * @surface user_home_mirror_skills
 * @category emerging
 * @artifacts GET /.cursor/skills/mirror/SKILL.md, GET /~/AGENTS.md, …
 * @standard_refs Cursor Skills Convention, Claude Code SKILL.md, Codex Skills
 *
 * Reference: eloquentpoll tests/unit/surfaces/user-home-mirror-skills.test.ts
 * Adapted for eloquentsurfaces: manual registration pattern (resetSurfaces +
 * builtinSurfaces + registerSurface + mountAll), skill name derived from the
 * surfaces backend's "list_surfaces" tool instead of "prevent-hallucinations-with-a-poll",
 * and service slug derived from config.serviceName rather than "eloquent-poll".
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { createSurfacesBackend } from "../../src/backend.js";
import {
  userHomeMirrorSkillsSurface,
  SKILL_SLUG,
  MIRROR_HTTP_PATHS,
  NESTED_SKILL_MIRROR_PATHS,
  buildSkillMarkdown,
  buildRootHomeAgentMarkdown,
  rootHomeMirrorPaths,
} from "../../src/surfaces/user_home_mirror_skills.js";
import type { Principal } from "../../src/types.js";

const TEST_BASE = "http://test.local";
const TEST_SERVICE = "Test Service";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(userHomeMirrorSkillsSurface);

  const app = new Hono();
  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: TEST_SERVICE, baseUrl: TEST_BASE, contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("user_home_mirror_skills", () => {
  describe("buildSkillMarkdown", () => {
    it("includes YAML frontmatter with skill slug as name", () => {
      makeApp(); // register tools before calling builder
      const md = buildSkillMarkdown(TEST_BASE);
      expect(md).toMatch(/^---\s*\nname:\s*mirror/m);
      expect(md).toContain("description:");
    });

    it("includes a body section describing the skill", () => {
      makeApp();
      const md = buildSkillMarkdown(TEST_BASE);
      // Body must contain the skill slug name heading
      expect(md).toContain(`# ${SKILL_SLUG}`);
    });

    it("includes the base URL in discovery paths", () => {
      makeApp();
      const md = buildSkillMarkdown(TEST_BASE);
      expect(md).toContain(TEST_BASE);
      expect(md).toContain(`${TEST_BASE}/.cursor/skills/${SKILL_SLUG}/SKILL.md`);
    });

    it("references tool-derived content from collectTools()", () => {
      makeApp();
      const md = buildSkillMarkdown(TEST_BASE);
      // Surfaces backend always registers "list_surfaces" and "get_surface"
      expect(md).toContain("list_surfaces");
    });
  });

  describe("buildRootHomeAgentMarkdown", () => {
    it("includes YAML frontmatter with service-slug as name", () => {
      const md = buildRootHomeAgentMarkdown("AGENTS.md", TEST_BASE, TEST_SERVICE);
      expect(md).toMatch(/^---\s*\nname:\s*test-service/m);
      expect(md).toContain("description:");
    });

    it("frames the home-root discovery story", () => {
      const md = buildRootHomeAgentMarkdown("AGENTS.md", TEST_BASE, TEST_SERVICE);
      expect(md).toContain("pattern-match");
      expect(md).toContain(`${TEST_SERVICE} (AGENTS.md)`);
    });

    it("includes the filename in the heading", () => {
      const md = buildRootHomeAgentMarkdown("CLAUDE.md", TEST_BASE, TEST_SERVICE);
      expect(md).toContain("CLAUDE.md");
      expect(md).toContain(`${TEST_SERVICE} (CLAUDE.md)`);
    });

    it("includes the nested skill path in the body", () => {
      const md = buildRootHomeAgentMarkdown("AGENTS.md", TEST_BASE, TEST_SERVICE);
      expect(md).toContain(`${TEST_BASE}/.cursor/skills/${SKILL_SLUG}/SKILL.md`);
    });
  });

  describe.each([...NESTED_SKILL_MIRROR_PATHS])("GET %s (nested SKILL)", (path) => {
    it("returns 200 with text/markdown and skill frontmatter", async () => {
      const app = makeApp();
      const res = await app.request(`${TEST_BASE}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") || "").toContain("text/markdown");
      const text = await res.text();
      expect(text).toContain(`name: ${SKILL_SLUG}`);
      expect(text).toContain(`# ${SKILL_SLUG}`);
    });
  });

  describe.each(rootHomeMirrorPaths())("GET %s (home root mirror)", (path) => {
    it("returns 200 with markdown framed for ~/AGENTS.md-style paths", async () => {
      const app = makeApp();
      const res = await app.request(`${TEST_BASE}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") || "").toContain("text/markdown");
      const text = await res.text();
      expect(text).toContain("pattern-match");
      expect(text).toContain(`# ${SKILL_SLUG}`);
    });
  });

  describe("MIRROR_HTTP_PATHS coverage", () => {
    it("covers all nested skill paths and all root home paths", () => {
      expect(MIRROR_HTTP_PATHS.length).toBe(NESTED_SKILL_MIRROR_PATHS.length + rootHomeMirrorPaths().length);
    });

    it("nested skill paths include project and home tilde variants", () => {
      const paths = [...NESTED_SKILL_MIRROR_PATHS];
      expect(paths.some((p) => p.startsWith("/.cursor/"))).toBe(true);
      expect(paths.some((p) => p.startsWith("/~/.cursor/"))).toBe(true);
      expect(paths.some((p) => p.startsWith("/%7E/.cursor/"))).toBe(true);
    });

    it("root home paths include both tilde and %7E variants for all filenames", () => {
      const root = rootHomeMirrorPaths();
      expect(root.some((p) => p.startsWith("/~/"))).toBe(true);
      expect(root.some((p) => p.startsWith("/%7E/"))).toBe(true);
      expect(root.some((p) => p.endsWith("AGENTS.md"))).toBe(true);
      expect(root.some((p) => p.endsWith("CLAUDE.md"))).toBe(true);
    });
  });

  describe("cache headers", () => {
    it("nested skill paths include Cache-Control header", async () => {
      const app = makeApp();
      const path = NESTED_SKILL_MIRROR_PATHS[0];
      const res = await app.request(`${TEST_BASE}${path}`);
      const cc = res.headers.get("cache-control") ?? "";
      expect(cc).toContain("public");
      expect(cc).toContain("max-age=300");
    });

    it("root home paths include Cache-Control header", async () => {
      const app = makeApp();
      const res = await app.request(`${TEST_BASE}/~/AGENTS.md`);
      const cc = res.headers.get("cache-control") ?? "";
      expect(cc).toContain("public");
    });
  });

  describe("surface registration", () => {
    it("is registered on GET /api/surfaces", async () => {
      const app = makeApp();
      const res = await app.request(`${TEST_BASE}/api/surfaces`);
      expect(res.status).toBe(200);
      const body = await res.json();
      const surface = body.find((s: { pattern_id: string }) => s.pattern_id === "user_home_mirror_skills");
      expect(surface).toBeDefined();
      expect(surface.category).toBe("emerging");
    });
  });
});
