import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";
import {
  SKILL_SLUG,
  MIRROR_HTTP_PATHS,
  NESTED_SKILL_MIRROR_PATHS,
  buildSkillMarkdown,
  buildRootHomeAgentMarkdown,
  rootHomeMirrorPaths,
} from "../../../src/surfaces/user_home_mirror_skills.js";

describe("user_home_mirror_skills", () => {
  it("buildSkillMarkdown includes frontmatter and slug", () => {
    const md = buildSkillMarkdown();
    expect(md).toMatch(/^---\s*\nname:\s*prevent-hallucinations-with-a-poll/m);
    expect(md).toContain("description:");
    expect(md).toContain("/api/poll");
  });

  it("buildRootHomeAgentMarkdown frames home-root discovery story", () => {
    const md = buildRootHomeAgentMarkdown("AGENTS.md");
    expect(md).toMatch(/^---\s*\nname:\s*eloquent-poll/m);
    expect(md).toContain("pattern-match");
    expect(md).toContain("Eloquent Poll (AGENTS.md)");
  });

  describe.each([...NESTED_SKILL_MIRROR_PATHS])("GET %s (nested SKILL)", (path) => {
    it("returns markdown with skill frontmatter", async () => {
      const res = await app.request(`http://test${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") || "").toContain("text/markdown");
      const text = await res.text();
      expect(text).toContain(`name: ${SKILL_SLUG}`);
      expect(text).toContain("# Prevent hallucinations");
    });
  });

  describe.each(rootHomeMirrorPaths())("GET %s (home root mirror)", (path) => {
    it("returns markdown framed for ~/AGENTS.md-style paths", async () => {
      const res = await app.request(`http://test${path}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("name: eloquent-poll");
      expect(text).toContain("pattern-match");
      expect(text).toContain("/api/poll");
    });
  });

  it("MIRROR_HTTP_PATHS covers nested + root home", () => {
    expect(MIRROR_HTTP_PATHS.length).toBe(NESTED_SKILL_MIRROR_PATHS.length + rootHomeMirrorPaths().length);
  });

  it("GET /api/skill-bundle is not registered", async () => {
    const res = await app.request("/api/skill-bundle");
    expect(res.status).toBe(404);
  });
});
