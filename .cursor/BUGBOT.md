# Bugbot — Trinity review for eloquent libraries

Follow [docs/trinity-review.md](../docs/trinity-review.md) for every pull request that touches `lib/*/`.

## Scope

Review only paths under `lib/<name>/` changed in this PR. Ignore unrelated files unless they alter how a lib's trinity artifacts are generated.

## Required checks

For each touched library, verify the PR keeps **spec**, **model**, **tests**, and **sec** in sync:

1. **Spec** — `lib/<name>/spec/SPEC.md` reflects all behavior changes. Cross-lib behavior stays under `## Dependencies`, not duplicated.
2. **Model** — `lib/<name>/model/` entities and constraints match the spec delta.
3. **Tests** — `lib/<name>/test/` covers every new or changed spec claim; removed behavior drops tests.
4. **Sec** — `lib/<name>/sec/` rules align with spec trust boundaries and model sensitive fields.

## Multi-lib PRs

Review each lib independently, then check group consistency: imports, integration tests, no spec duplication across libs.

## Comment style

- Inline comments on lines where an artifact is out of sync.
- One summary comment with verdict: **TRINITY PASS**, **TRINITY FAIL**, or **TRINITY N/A**.
- Cite concrete file paths and missing mappings (e.g. "spec adds Order.cancel but no test in lib/orders/test/").

## Do not

- Approve on trinity pass alone if unrelated bugs exist.
- Flag style-only changes in trinity artifacts unless they hide semantic drift.
- Re-review another lib's internals when only an import contract changed.

## Automation overlap

This repo also uses a Cursor Automation (see `.cursor/automations/trinity-pr-review.md`). Bugbot and the automation should use the same verdict format to avoid conflicting summaries.
