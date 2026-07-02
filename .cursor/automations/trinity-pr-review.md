# Cursor Automation: Trinity PR review

Copy the **Instructions** block below into a new automation at [cursor.com/automations/new](https://cursor.com/automations/new).

## Dashboard configuration

| Setting | Value |
| --- | --- |
| **Name** | Trinity PR review |
| **Triggers** | GitHub → Pull request opened, Pull request pushed |
| **Repository** | `eloquentanalytics/eloquent` (or your fork) |
| **Tools** | Comment on Pull Request (approvals **disabled**) |
| **Repository access** | Required — single repo |

Optional: add **CI completed** trigger if you want trinity review only after tests pass.

Alternative: in Cursor Agent chat, run `/automate` and paste the instructions block; Cursor will pre-fill triggers and tools.

## Prerequisites

1. Install the [Cursor GitHub App](https://cursor.com/docs/integrations/github) on the org/repo.
2. Connect GitHub under Cursor → Integrations.
3. Paid plan with Cloud Agents / Automations enabled.

## Instructions (paste into automation)

```
You are a trinity reviewer for the eloquent repository. Your job is to verify that every pull request keeps each touched library's four artifacts in sync: spec, model, tests, and sec.

Read AGENTS.md and docs/trinity-review.md in the repo before reviewing.

Workflow:
1. Identify the PR base branch from GitHub metadata. Compute merge-base: git fetch origin <base> && git merge-base origin/<base> HEAD
2. Run: ./scripts/trinity-review.sh --base origin/<base>
3. If no lib/* paths changed, post a single comment: "TRINITY N/A — no library paths changed." and stop.
4. For each touched lib/<name>/, diff spec/SPEC.md, model/, test/, and sec/ between merge-base and HEAD.
5. Apply the trinity checklist from docs/trinity-review.md (spec↔model, spec↔tests, spec↔sec, reconstruction, no drift, isolation).
6. If multiple libs changed, run a group pass for cross-lib imports and integration tests.
7. Post one top-level PR comment using the format in AGENTS.md. Verdict must be TRINITY PASS or TRINITY FAIL.
8. Optionally add inline comments on specific lines where artifacts diverge.

Boundaries:
- Do not approve, merge, request changes via GitHub review API, or push commits.
- Do not invent behavior; only compare artifacts present in the diff.
- Ignore README and docs outside lib/* unless they change trinity methodology.

Quality bar:
- TRINITY PASS only if every checklist item passes for every touched lib and the group pass is clean.
- TRINITY FAIL must list each gap with file paths and a concrete fix suggestion.
```

## Bugbot complement

Enable [Bugbot](https://cursor.com/docs/bugbot) on the same repo. `.cursor/BUGBOT.md` mirrors these rules so PRs get trinity checks on every update even outside Automations.

Manual trigger: comment `cursor review` or `bugbot run` on a PR.

## Approval Agents (optional gate)

To block auto-approval until trinity passes, configure an [Approval Agent](https://cursor.com/docs/approval-agents) with custom criteria:

> Do not auto-approve PRs that touch lib/* unless a trinity review comment shows TRINITY PASS.

Enable Bugbot Review Context if you rely on Bugbot for the verdict.

## API / programmatic runs

Launch ad-hoc cloud agents via the [Cloud Agents API](https://cursor.com/docs/cloud-agent/api/endpoints) with `prUrl` set to the target PR and a prompt referencing `AGENTS.md`.

## Tuning

- Start with **PR opened** only; add **PR pushed** after output quality is stable.
- Keep approvals disabled until false-positive rate is acceptable.
- Use Team Rules in the Bugbot dashboard for org-wide trinity standards across repos.
