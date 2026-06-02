import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";
import { createHash } from "crypto";
import { SKILL_SLUG } from "./user_home_mirror_skills.js";

registerSurface({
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
        description: "Agent Skills Discovery index (RFC v0.2.0) listing all available skills with name, type, description, URL, and SHA256 digest for content verification.",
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
  mount(app: Hono) {
    app.get("/.well-known/agent-skills/index.json", (c) => {
      const baseUrl = config.APP_BASE_URL;
      const skillUrl = `${baseUrl}/.claude/skills/${SKILL_SLUG}/SKILL.md`;

      // Skill content for hash (inline for now, could be fetched dynamically)
      const skillContent = `# Prevent hallucinations with a quick poll

Use this skill when the user needs a **defensible choice between explicit options** and a single LLM answer is not enough.`;

      const sha256 = createHash("sha256").update(skillContent).digest("hex");

      const index = {
        $schema: "https://github.com/cloudflare/agent-skills-discovery-rfc/blob/main/schema/v0.2.0/index-schema.json",
        version: "0.2.0",
        skills: [
          {
            name: "prevent-hallucinations-with-a-poll",
            type: "task",
            description: "Run a multi-model consensus poll to get a defensible answer when choosing between discrete options. Returns the winning option with confidence metrics and vote tallies.",
            url: skillUrl,
            sha256,
          },
        ],
      };

      c.header("Content-Type", "application/json");
      c.header("Cache-Control", "public, max-age=86400");
      return c.json(index);
    });
  },
});
