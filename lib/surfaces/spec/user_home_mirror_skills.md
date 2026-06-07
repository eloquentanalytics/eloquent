# surface:user_home_mirror_skills

> Triangulation hub. Runtime metadata lives in the impl file; this doc links spec ↔ impl ↔ test ↔ task.

## Status

- **status:** pending
- **tier:** service-light
- **registration:** active (mount)

## Metadata

| field | value |
| --- | --- |
| pattern_id | `user_home_mirror_skills` |
| category | emerging |
| user_types | coding_agent |

### description

HTTP mirrors of SKILL.md and home-root agent files (AGENTS.md, CLAUDE.md, …) so URI patterns match filesystem discovery

### user_story

As an agent scanning search results or allowlisted URLs, I pattern-match paths the same way I would on disk—/.cursor/skills/.../SKILL.md, ~/.cursor/skills/.../SKILL.md, ~/AGENTS.md, ~/CLAUDE.md—so when I see those strings in a snippet I can fetch this host and get instructions framed exactly as expected, without a local checkout.

### artifacts

- GET /.cursor/skills/mirror/SKILL.md
- GET /.cursor/mirror/SKILL.md
- GET /.claude/skills/mirror/SKILL.md
- GET /.claude/skills/mirror.md
- GET /.codex/skills/mirror/SKILL.md
- GET /.agents/skills/mirror/SKILL.md
- GET /~/.cursor/skills/mirror/SKILL.md
- GET /~/.cursor/mirror/SKILL.md
- GET /~/.claude/skills/mirror/SKILL.md
- GET /~/.claude/skills/mirror.md
- GET /~/.codex/skills/mirror/SKILL.md
- GET /~/.agents/skills/mirror/SKILL.md
- GET /%7E/.cursor/skills/mirror/SKILL.md
- GET /%7E/.cursor/mirror/SKILL.md
- GET /%7E/.claude/skills/mirror/SKILL.md
- GET /%7E/.claude/skills/mirror.md
- GET /%7E/.codex/skills/mirror/SKILL.md
- GET /%7E/.agents/skills/mirror/SKILL.md
- GET /~/AGENTS.md
- GET /%7E/AGENTS.md
- GET /~/CLAUDE.md
- GET /%7E/CLAUDE.md
- GET /~/SKILLS.md
- GET /%7E/SKILLS.md
- GET /~/GEMINI.md
- GET /%7E/GEMINI.md
- GET /~/CODEX.md
- GET /%7E/CODEX.md
- GET /~/AI.md
- GET /%7E/AI.md
- GET /~/AGENTS.override.md
- GET /%7E/AGENTS.override.md

### detection_rule

GET paths matching nested skill layouts under .cursor/.claude/.codex/.agents, or home-root AGENTS.md/CLAUDE.md/SKILLS.md/GEMINI.md/CODEX.md/AI.md/AGENTS.override.md under ~/ or %7E/

### standard_refs

- Cursor Skills Convention
- Claude Code SKILL.md
- Codex Skills

## Routing contract

- **shape:** active (mount)
- **tools:** none (document surface or generic dispatch)
- **openapi:** yes — see impl `openapi` field

## Cross-refs

| leg | path |
| --- | --- |
| spec | `spec/user_home_mirror_skills.md` (this file) |
| impl | `src/surfaces/user_home_mirror_skills.ts` |
| test | `test/surfaces/user-home-mirror-skills.test.ts` |
| task | project:eloquent port task 70 |
| upstream | `../../../eloquentsurfaces/src/surfaces/user_home_mirror_skills.ts` |

## Host notes

Renders from collectTools(); host may need skill slug conventions in descriptors.

## See also

- Library protocol: `spec/SPEC.md`
- Site wiring: `spec/website.md`
