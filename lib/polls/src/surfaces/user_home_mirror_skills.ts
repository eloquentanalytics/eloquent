import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { config } from "../config.js";

/** Stable skill id / directory name (hyphenated), aligned with Cursor & Claude Code conventions. */
export const SKILL_SLUG = "prevent-hallucinations-with-a-poll";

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

function skillBodyMarkdown(): string {
  const base = config.APP_BASE_URL.replace(/\/+$/, "");
  return `# Prevent hallucinations with a quick poll

Use this skill when the user needs a **defensible choice between explicit options** and a single LLM answer is not enough.

## When to use

- “Which option should I pick?” with 2–10 discrete choices
- High-stakes or ambiguous decisions where **agreement across models** matters
- You want **structured JSON** (winner, confidence, poll id) instead of prose

## Quick poll (minimal JSON)

Send **only** \`question\` for supported preset questions (the API returns proposed \`options\`, winner \`answer\`, summary \`reasoning\`, \`cost\`). Otherwise send \`question\` + \`options\`, or a \`poll\` string. (\`q\` / \`o\` are accepted aliases.)

\`\`\`bash
curl -sS -X POST ${base}/api/poll \\\\
  -H "Authorization: Bearer $EP_API_KEY" \\\\
  -H "Content-Type: application/json" \\\\
  -d "{\\"question\\":\\"How can an AI agent ensure it doesn't hallucinate?\\"}"
\`\`\`

Response shape: \`{ "question", "options", "answer", "reasoning", "cost" }\` — \`reasoning\` is a short line like \`"87% confidence reached after 12 variants"\`; \`cost\` is estimated USD for the poll.

Or with explicit options:

\`\`\`json
{ "question": "Your question?", "options": ["Option A", "Option B"] }
\`\`\`

Combined string form:

\`\`\`json
{ "poll": "Ship now or wait? [Ship now, Wait]" }
\`\`\`

## Full poll (structured body)

\`\`\`bash
curl -sS -X POST ${base}/api/poll \\\\
  -H "Authorization: Bearer $EP_API_KEY" \\\\
  -H "Content-Type: application/json" \\\\
  -d '{"question":"…","options":["A","B"],"preset":"efficient","confidence_threshold":0.85,"max_cost_usd":0.5}'
\`\`\`

Include \`"surface": "user_home_mirror_skills"\` in the body if you track provenance.

## Before spending balance

\`GET https://account.eloquentanalytics.com/api/balance\` — avoid starting expensive polls with insufficient credits. Balance, deposits, and wallet auth are served by the account service, not this host.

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

Same **home** layout with tilde percent-encoded (\`%7E\`): parallel paths under \`/%7E/.cursor/\`, etc. — see OpenAPI \`/api/openapi.json\`.

### User home **root** agent files (\`~/AGENTS.md\`, …)

| Pattern | URL |
|---------|-----|
| \`~/AGENTS.md\`, \`~/CLAUDE.md\`, \`~/SKILLS.md\`, \`~/GEMINI.md\`, … | \`${base}/~/AGENTS.md\` (and \`${base}/%7E/AGENTS.md\`) |

Also see \`${base}/llms.txt\`, \`${base}/api/openapi.json\`, and the model catalog \`${base}/models\`.

## MCP

If MCP is configured for this host, use tool \`poll_question\` with \`question\` and \`options\` (see OpenAPI \`/api/mcp\`).
`;
}

/**
 * Markdown skill file with YAML frontmatter (Cursor / Claude Code / Codex-style agents).
 * Served at HTTP paths that mirror common on-disk discovery layouts so agents can fetch
 * the same relative path against the API host.
 */
export function buildSkillMarkdown(): string {
  return `---
name: ${SKILL_SLUG}
description: >-
  Run a quick multi-model consensus poll via Eloquent Poll to reduce single-model hallucination
  risk when choosing between discrete options; includes shorthand and full REST shapes.
---

${skillBodyMarkdown()}`;
}

/**
 * Content for \`~/AGENTS.md\`-style root files: same operational guidance, framed for agents
 * that match on home-root filenames (search snippets, URI allowlists).
 */
export function buildRootHomeAgentMarkdown(filename: string): string {
  const base = config.APP_BASE_URL.replace(/\/+$/, "");
  const skillPath = `${base}/.cursor/skills/${SKILL_SLUG}/SKILL.md`;
  return `---
name: eloquent-poll
description: >-
  Eloquent Poll: multi-model consensus polls and poll API. Mirrored as ~/${filename} for
  agent discovery (same path shape as on disk at user home root).
---

# Eloquent Poll (${filename})

**Why this URL exists:** Coding agents often **pattern-match** instruction files by **path shape**—the same strings they would see in a repo or home directory (\`~/AGENTS.md\`, \`~/CLAUDE.md\`, \`~/GEMINI.md\`, …). When an agent browses **search results, sitemaps, or URI lists**, it expects those filenames to appear **exactly** as on a filesystem. This host serves that shape at \`${base}/~/${filename}\` and \`${base}/%7E/${filename}\` so discovery works without a local copy.

The nested skill (folder layout) with full \`SKILL.md\` semantics lives at **${skillPath}** and the paths in the section below.

---

${skillBodyMarkdown()}`;
}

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

function markdownResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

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

export const userHomeMirrorSkillsSurface: HonoSurfaceRegistration = {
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
  },
  openapi: openapiPaths(),
  mount(app: Hono) {
    for (const path of NESTED_SKILL_MIRROR_PATHS) {
      app.get(path, () => markdownResponse(buildSkillMarkdown()));
    }
    for (const f of ROOT_HOME_AGENT_FILENAMES) {
      app.get(`/~/` + f, () => markdownResponse(buildRootHomeAgentMarkdown(f)));
      app.get(`/%7E/` + f, () => markdownResponse(buildRootHomeAgentMarkdown(f)));
    }
  },
};