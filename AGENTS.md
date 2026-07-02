# AGENTS.md — Cloud Agent instructions for eloquent

Instructions for Cursor Cloud Agents and Automations running in this repository.

## Repository purpose

Eloquent is a semantic data modeling language. Libraries under `lib/<name>/` are isolated units documented by a **trinity** of artifacts: spec, model, tests, and sec. See [docs/trinity-review.md](docs/trinity-review.md).

## Environment setup

```bash
chmod +x scripts/trinity-review.sh
```

No secrets are required for trinity review runs. If you add build/test tooling later, document commands here.

## Trinity PR review (primary cloud-agent task)

When triggered on a pull request:

1. Read [docs/trinity-review.md](docs/trinity-review.md) and follow it exactly.
2. Determine merge-base against the PR base branch (use `git merge-base`, not tip of base).
3. Run `./scripts/trinity-review.sh --base origin/<base-branch>` to list touched libs.
4. For each touched lib, compare spec, model, test, and sec at merge-base vs HEAD.
5. If multiple libs change, complete per-lib reviews then a group pass for cross-lib contracts.
6. Post results using **Comment on Pull Request** (top-level summary comment).

### Output format

Use this structure in the PR comment:

```markdown
## Trinity review

**Verdict:** TRINITY PASS | TRINITY FAIL | TRINITY N/A

### lib/<name>
- Spec ↔ model: pass/fail — notes
- Spec ↔ tests: pass/fail — notes
- Spec ↔ sec: pass/fail — notes
- Gaps: (bullet list or "none")

### Group pass (multi-lib only)
- notes

### Suggested fixes
- numbered list
```

Do **not** approve, merge, or push commits unless explicitly enabled in the automation.

## Key paths

| Path | Purpose |
| --- | --- |
| `lib/*/spec/SPEC.md` | Library behavioral spec |
| `lib/*/model/` | Data model |
| `lib/*/test/` | Tests |
| `lib/*/sec/` | Security rules |
| `.cursor/automations/trinity-pr-review.md` | Automation prompt to paste in Cursor dashboard |
| `.cursor/BUGBOT.md` | Bugbot PR review rules |

## PR target branch

Pull requests should target `main` unless the PR metadata specifies otherwise.

## Related rules

- Trinity review rule: `.cursor/rules/trinity-review.mdc`
- Full methodology: `docs/trinity-review.md`
