/**
 * agent_skills_index_surface — Agent Skills Discovery index.
 *
 * Serves /.well-known/agent-skills/index.json listing all available skills
 * derived from registered tools, with SHA256 digests for content verification,
 * per the Agent Skills Discovery RFC v0.2.0.
 */

import { createHash } from "crypto";
import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

export const agentSkillsIndexSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "agent_skills_index_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Agent Skills Discovery index listing available skills with SHA256 digests",
    user_story:
      "As an agent performing skills discovery, I fetch /.well-known/agent-skills/index.json to enumerate all available skills with their names, descriptions, URLs, and content hashes, because the Agent Skills Discovery RFC standardizes how agents find and verify skills.",
    artifacts: ["GET /.well-known/agent-skills/index.json"],
    detection_rule: "GET request to /.well-known/agent-skills/index.json",
    standard_refs: ["Agent Skills Discovery RFC v0.2.0"],
  },
  openapi: {
    "/.well-known/agent-skills/index.json": {
      get: {
        operationId: "getAgentSkillsIndex",
        summary: "Agent Skills index",
        description:
          "Agent Skills Discovery index (RFC v0.2.0) listing all available skills with name, type, description, URL, and SHA256 digest for content verification.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "Agent skills index",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/.well-known/agent-skills/index.json", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");

      const skills = collectTools().map((tool) => {
        const skillContent = `# ${tool.name}\n\n${tool.description}`;
        const sha256 = createHash("sha256").update(skillContent).digest("hex");
        return {
          name: tool.name,
          type: "task",
          description: tool.description,
          url: `${base}/.well-known/agent-skills/${tool.name}/SKILL.md`,
          sha256,
        };
      });

      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.json({
        $schema:
          "https://github.com/cloudflare/agent-skills-discovery-rfc/blob/main/schema/v0.2.0/index-schema.json",
        version: "0.2.0",
        skills,
      });
    });
  },
};
