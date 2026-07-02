# Trinity review

Each library under `lib/<name>/` is self-contained. Its behavior must be fully described by four artifacts that stay in sync:

| Artifact | Path | Role |
| --- | --- | --- |
| **Spec** | `lib/<name>/spec/SPEC.md` | Authoritative prose definition of the library's behavior, excluding functionality imported from other libs |
| **Data model** | `lib/<name>/model/` | Eloquent (or generated) model source that encodes entities, relationships, and constraints |
| **Tests** | `lib/<name>/test/` | Executable checks that every spec claim and model constraint is exercised |
| **Sec** | `lib/<name>/sec/` | Security, authorization, and trust-boundary rules implied by the spec and model |

Together these form a **trinity** (four views of one truth): each artifact must be reconstructible from the others with **no functionality lost** and **no undocumented behavior added**.

## What "trinity" means

A PR change is **trinity-consistent** when, for every touched library:

1. **Coverage** — Every behavior added, removed, or changed in code appears in the spec delta, model delta, test delta, and sec delta (or is explicitly marked out-of-scope with justification).
2. **Reconstruction** — Reading any one artifact after the PR, you can derive the other three without guessing.
3. **No drift** — Nothing in tests/sec/model asserts behavior absent from the spec; nothing in the spec lacks a test or sec rule where applicable.
4. **Isolation** — Cross-lib dependencies are named imports only; a lib's spec does not redefine another lib's behavior.

When multiple libraries change in one PR, each lib is reviewed **independently first**, then a **group pass** checks cross-lib contracts (imports, shared types, integration tests).

## Review procedure (before vs after)

For each affected `lib/<name>/`:

### 1. Establish merge base

Compare the PR branch to its base using merge-base (not tip-of-base):

```bash
BASE="${GITHUB_BASE_REF:-main}"
git fetch origin "$BASE"
MERGE_BASE="$(git merge-base "origin/$BASE" HEAD)"
```

### 2. Snapshot the four artifacts at merge-base and at HEAD

```bash
LIB="example"   # repeat per touched lib
for ref in "$MERGE_BASE" HEAD; do
  git show "$ref:lib/$LIB/spec/SPEC.md" 2>/dev/null || echo "(missing at $ref)"
  git ls-tree -r --name-only "$ref" "lib/$LIB/model/" 2>/dev/null
  git ls-tree -r --name-only "$ref" "lib/$LIB/test/" 2>/dev/null
  git ls-tree -r --name-only "$ref" "lib/$LIB/sec/" 2>/dev/null
done
```

Or use the helper:

```bash
./scripts/trinity-review.sh --lib example --base origin/main
```

### 3. Diff each artifact class

```bash
git diff "$MERGE_BASE"..HEAD -- "lib/$LIB/spec/" "lib/$LIB/model/" "lib/$LIB/test/" "lib/$LIB/sec/"
```

### 4. Run the trinity checklist

For each logical change in the PR, answer:

| Question | Pass criteria |
| --- | --- |
| Spec ↔ model | Every new/changed entity, relationship, or constraint in the model appears in SPEC.md (or spec was updated in the same PR) |
| Spec ↔ tests | Every new spec bullet has a test; removed spec bullets have removed tests |
| Spec ↔ sec | Every trust boundary, role, or sensitive field in spec has a sec rule; sec rules map to spec sections |
| Model ↔ tests | Tests reference model artifacts that exist; no tests for deleted model elements |
| Model ↔ sec | Sec rules reference model fields/entities that exist |
| Tests ↔ sec | Security tests live in `test/`; policy definitions live in `sec/`; both stay aligned |

### 5. Verdict

Post one of:

- **TRINITY PASS** — All touched libs consistent; group pass clean (if multi-lib).
- **TRINITY FAIL** — List each gap with file paths and suggested fix.
- **TRINITY N/A** — No `lib/*` paths changed; skip trinity review.

## Multi-library PRs

1. Detect touched libs: any path matching `lib/<name>/`.
2. Run steps 1–5 **per lib** in parallel (independent verdict sections).
3. **Group pass**: verify import statements in specs, shared integration tests under `lib/<name>/test/integration/`, and that no lib's spec duplicates another's definitions.

## Out of scope for a lib spec

Document in SPEC.md under `## Dependencies` when behavior comes from another lib. The trinity review for lib A does not re-validate lib B's internals—only that imports and contracts are correct.

## Related automation

- Cursor Automation prompt: [`.cursor/automations/trinity-pr-review.md`](../.cursor/automations/trinity-pr-review.md)
- Bugbot rules: [`.cursor/BUGBOT.md`](../.cursor/BUGBOT.md)
- Cloud agent setup: [`AGENTS.md`](../AGENTS.md)
