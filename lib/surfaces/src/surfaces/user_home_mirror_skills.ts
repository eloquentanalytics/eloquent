/**
 * user_home_mirror_skills — HTTP mirrors of SKILL.md and home-root agent files.
 *
 * Serves markdown skill files at paths that mirror common on-disk discovery
 * layouts so agents can fetch the same relative path against the API host.
 * Paths mirror project roots (.cursor/.claude/.codex/.agents) and user home
 * roots (~/.cursor, ~/.claude, … plus %7E variants).
 *
 * Reference: eloquentpoll src/surfaces/user_home_mirror_skills.ts
 * Ported to eloquentsurfaces patterns: framework-neutral SurfaceRegistration,
 * config.serviceName / config.baseUrl replacing hardcoded values, and skill
 * content derived from collectTools() rather than poll-specific skill names.
 *
 * standard_refs: Cursor Skills Convention, Claude Code SKILL.md, Codex Skills
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

// ---------------------------------------------------------------------------
// Skill slug
// ---------------------------------------------------------------------------

/**
 * Stable skill id / directory name (hyphenated), aligned with Cursor & Claude
 * Code conventions. Derived from the first registered tool name; falls back to
 * "mirror" which is always present in the reference backend.
 */
export const SKILL_SLUG = "mirror";

// ---------------------------------------------------------------------------
// Home-root agent filenames
// ---------------------------------------------------------------------------

/** Filenames commonly placed at user home or project root for agent instructions (cross-tool + vendor CLIs). */
export const ROOT_HOME_AGENT_FILENAMES = [
  "AGENTS.md", // cross-tool standard (Agentic AI Foundation / many IDEs)
  "CLAUDE.md", // Claude Code
  "SKILLS.md", // generic skills index / some stacks
  "GEMINI.md", // Google Gemini CLI project/global context
  "CODEX.md", // Codex / OpenAI-style naming
  "AI.md", // lightweight project agent file (common template)
  "AGENTS.override.md", // Codex CLI override precedence
] as const;

// ---------------------------------------------------------------------------
// Markdown builders
// ---------------------------------------------------------------------------

function skillBodyMarkdown(base: string): string {
  const tools = collectTools();
  const primaryTool = tools[0] ?? { name: SKILL_SLUG, description: "Mirror the inbound request." };

  const toolListSection =
    tools.length > 0
      ? tools
          .map((t) => `- **\`${t.name}\`** — ${t.description}`)
          .join("\n")
      : `- **\`${SKILL_SLUG}\`** — Mirror the inbound request.`;

  return `# ${primaryTool.name}

${primaryTool.description}

## Available tools

${toolListSection}

## Quick invocation

\`\`\`bash
curl -sX POST ${base}/api/echo \\
  -H "Content-Type: application/json" \\
  -d '{"input":"hello"}'
\`\`\`

## Discovery on this host

These paths return **the skill document** (nested \`SKILL.md\` layouts). They mirror what agents scan for on disk: **project** roots (repo checkout) and **user home** roots (\`~\` = home directory), plus the same home paths with \`%7E\` instead of \`~\` (common URL encoding).

### Project (repo-relative) — \`.cursor\`, \`.claude\`, \`.codex\`, \`.agents\`

| Pattern | URL |
|---------|-----|
| \`.cursor/skills/<skill>/SKILL.md\` | \`${base}/.cursor/skills/${SKILL_SLUG}/SKILL.md\` |
| \`.cursor/<skill>/SKILL.md\` | \`${base}/.cursor/${SKILL_SLUG}/SKILL.md\` |
| \`.claude/skills/<skill>/SKILL.md\` | \`${base}/.claude/skills/${SKILL_SLUG}/SKILL.md\` |
| \`.claude/skills/<skill>.md\` | \`${base}/.claude/skills/${SKILL_SLUG}.md\` |
| \`.codex/skills/<skill>/SKILL.md\` | \`${base}/.codex/skills/${SKILL_SLUG}/SKILL.md\` |
| \`.agents/skills/<skill>/SKILL.md\` | \`${base}/.agents/skills/${SKILL_SLUG}/SKILL.md\` |

### User home — \`~/.cursor\`, \`~/.claude\`, … (global skills)

| Pattern | URL |
|---------|-----|
| \`~/.cursor/skills/<skill>/SKILL.md\` | \`${base}/~/.cursor/skills/${SKILL_SLUG}/SKILL.md\` |
| \`~/.cursor/<skill>/SKILL.md\` | \`${base}/~/.cursor/${SKILL_SLUG}/SKILL.md\` |
| \`~/.claude/skills/<skill>/SKILL.md\` | \`${base}/~/.claude/skills/${SKILL_SLUG}/SKILL.md\` |
| \`~/.claude/skills/<skill>.md\` | \`${base}/~/.claude/skills/${SKILL_SLUG}.md\` |
| \`~/.codex/skills/<skill>/SKILL.md\` | \`${base}/~/.codex/skills/${SKILL_SLUG}/SKILL.md\` |
| \`~/.agents/skills/<skill>/SKILL.md\` | \`${base}/~/.agents/skills/${SKILL_SLUG}/SKILL.md\` |

Same **home** layout with tilde percent-encoded (\`%7E\`): parallel paths under \`/%7E/.cursor/\`, etc.

### User home **root** agent files (\`~/AGENTS.md\`, …)

| Pattern | URL |
|---------|-----|
| \`~/AGENTS.md\`, \`~/CLAUDE.md\`, \`~/SKILLS.md\`, \`~/GEMINI.md\`, … | \`${base}/~/AGENTS.md\` (and \`${base}/%7E/AGENTS.md\`) |

Also see \`${base}/llms.txt\`, \`${base}/api/openapi.json\`, and the surface catalog \`${base}/api/surfaces\`.
`;
}

/**
 * Markdown skill file with YAML frontmatter (Cursor / Claude Code / Codex-style agents).
 * Served at HTTP paths that mirror common on-disk discovery layouts so agents can fetch
 * the same relative path against the API host.
 */
export function buildSkillMarkdown(base = ""): string {
  const resolvedBase = base || "http://localhost";
  return `---
name: ${SKILL_SLUG}
description: >-
  ${collectTools().find((t) => t.name === SKILL_SLUG)?.description ?? "Echo back the normalized tool_call and the inbound request shape."}
---

${skillBodyMarkdown(resolvedBase)}`;
}

/**
 * Content for \`~/AGENTS.md\`-style root files: same operational guidance, framed for agents
 * that match on home-root filenames (search snippets, URI allowlists).
 */
export function buildRootHomeAgentMarkdown(filename: string, base = "", serviceName = ""): string {
  const resolvedBase = base || "http://localhost";
  const resolvedServiceName = serviceName || "eloquentsurfaces";
  const serviceSlug = resolvedServiceName.toLowerCase().replace(/\s+/g, "-");
  const skillPath = `${resolvedBase}/.cursor/skills/${SKILL_SLUG}/SKILL.md`;
  return `---
name: ${serviceSlug}
description: >-
  ${resolvedServiceName}: skill mirrors and agent instruction files. Mirrored as ~/${filename} for
  agent discovery (same path shape as on disk at user home root).
---

# ${resolvedServiceName} (${filename})

**Why this URL exists:** Coding agents often **pattern-match** instruction files by **path shape**—the same strings they would see in a repo or home directory (\`~/AGENTS.md\`, \`~/CLAUDE.md\`, \`~/GEMINI.md\`, …). When an agent browses **search results, sitemaps, or URI lists**, it expects those filenames to appear **exactly** as on a filesystem. This host serves that shape at \`${resolvedBase}/~/${filename}\` and \`${resolvedBase}/%7E/${filename}\` so discovery works without a local copy.

The nested skill (folder layout) with full \`SKILL.md\` semantics lives at **${skillPath}** and the paths in the section below.

---

${skillBodyMarkdown(resolvedBase)}`;
}

// ---------------------------------------------------------------------------
// Path constants and helpers
// ---------------------------------------------------------------------------

/** Nested \`SKILL.md\` mirror paths only (excludes ~/AGENTS.md-style root files). */
export const NESTED_SKILL_MIRROR_PATHS = [
  `/.cursor/skills/${SKILL_SLUG}/SKILL.md`,
  `/.cursor/${SKILL_SLUG}/SKILL.md`,
  `/.claude/skills/${SKILL_SLUG}/SKILL.md`,
  `/.claude/skills/${SKILL_SLUG}.md`,
  `/.codex/skills/${SKILL_SLUG}/SKILL.md`,
  `/.agents/skills/${SKILL_SLUG}/SKILL.md`,
  `/~/.cursor/skills/${SKILL_SLUG}/SKILL.md`,
  `/~/.cursor/${SKILL_SLUG}/SKILL.md`,
  `/~/.claude/skills/${SKILL_SLUG}/SKILL.md`,
  `/~/.claude/skills/${SKILL_SLUG}.md`,
  `/~/.codex/skills/${SKILL_SLUG}/SKILL.md`,
  `/~/.agents/skills/${SKILL_SLUG}/SKILL.md`,
  `/%7E/.cursor/skills/${SKILL_SLUG}/SKILL.md`,
  `/%7E/.cursor/${SKILL_SLUG}/SKILL.md`,
  `/%7E/.claude/skills/${SKILL_SLUG}/SKILL.md`,
  `/%7E/.claude/skills/${SKILL_SLUG}.md`,
  `/%7E/.codex/skills/${SKILL_SLUG}/SKILL.md`,
  `/%7E/.agents/skills/${SKILL_SLUG}/SKILL.md`,
] as const;

export function rootHomeMirrorPaths(): string[] {
  const out: string[] = [];
  for (const f of ROOT_HOME_AGENT_FILENAMES) {
    out.push(`/~/` + f);
    out.push(`/%7E/` + f);
  }
  return out;
}

/** Every HTTP path registered by this surface (OpenAPI + tests). */
export const MIRROR_HTTP_PATHS: readonly string[] = [...NESTED_SKILL_MIRROR_PATHS, ...rootHomeMirrorPaths()];

// ---------------------------------------------------------------------------
// OpenAPI path descriptors
// ---------------------------------------------------------------------------

function openapiPaths(): Record<string, object> {
  const getSkill = {
    summary: "Mirrored SKILL.md (nested skill layout)",
    description:
      "YAML frontmatter + body. Paths match project (.cursor/skills/…) and home (~/.cursor/skills/…, %7E/) discovery.",
    tags: ["Developer Tools"],
    responses: {
      "200": {
        description: "text/markdown",
        content: { "text/markdown": { schema: { type: "string" } } },
      },
    },
  };
  const getRoot = {
    summary: "Mirrored home-root agent file (AGENTS.md, CLAUDE.md, …)",
    description:
      "Same operational content framed for ~/AGENTS.md-style paths; for agents that match filenames in search/URI lists.",
    tags: ["Developer Tools"],
    responses: {
      "200": {
        description: "text/markdown",
        content: { "text/markdown": { schema: { type: "string" } } },
      },
    },
  };
  const o: Record<string, object> = {};
  for (const p of NESTED_SKILL_MIRROR_PATHS) o[p] = { get: getSkill };
  for (const p of rootHomeMirrorPaths()) o[p] = { get: getRoot };
  return o;
}

// ---------------------------------------------------------------------------
// Surface registration
// ---------------------------------------------------------------------------

function markdownResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

export const userHomeMirrorSkillsSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "user_home_mirror_skills",
    category: "emerging",
    user_types: ["coding_agent"],
    description:
      "HTTP mirrors of SKILL.md and home-root agent files (AGENTS.md, CLAUDE.md, …) so URI patterns match filesystem discovery",
    user_story:
      "As an agent scanning search results or allowlisted URLs, I pattern-match paths the same way I would on disk—/.cursor/skills/.../SKILL.md, ~/.cursor/skills/.../SKILL.md, ~/AGENTS.md, ~/CLAUDE.md—so when I see those strings in a snippet I can fetch this host and get instructions framed exactly as expected, without a local checkout.",
    artifacts: MIRROR_HTTP_PATHS.map((p) => `GET ${p}`),
    detection_rule:
      "GET paths matching nested skill layouts under .cursor/.claude/.codex/.agents, or home-root AGENTS.md/CLAUDE.md/SKILLS.md/GEMINI.md/CODEX.md/AI.md/AGENTS.override.md under ~/ or %7E/",
    standard_refs: ["Cursor Skills Convention", "Claude Code SKILL.md", "Codex Skills"],
  },
  openapi: openapiPaths(),
  mount(router, { config }) {
    const base = config.baseUrl.replace(/\/$/, "");
    const serviceName = config.serviceName;

    for (const path of NESTED_SKILL_MIRROR_PATHS) {
      router.get(path, () => markdownResponse(buildSkillMarkdown(base)));
    }
    for (const f of ROOT_HOME_AGENT_FILENAMES) {
      router.get(`/~/` + f, () => markdownResponse(buildRootHomeAgentMarkdown(f, base, serviceName)));
      router.get(`/%7E/` + f, () => markdownResponse(buildRootHomeAgentMarkdown(f, base, serviceName)));
    }
  },
};
