# Libraries

Each directory under `lib/<name>/` is an isolated library. Everything needed to understand and verify the library (except explicit cross-lib imports) lives inside that directory.

## Layout

```
lib/<name>/
├── spec/
│   └── SPEC.md       # Full behavioral definition (required)
├── model/            # Data model source (eloquent markdown, generated SQL, etc.)
├── test/             # Tests proving spec + model behavior
├── sec/              # Security / authorization / trust-boundary rules
└── AGENTS.md         # Optional: lib-specific instructions for cloud agents
```

## SPEC.md contract

`spec/SPEC.md` is the human-readable source of truth for **this lib only**:

- Describe entities, operations, invariants, and error behavior.
- List cross-lib dependencies under `## Dependencies`; do not copy other libs' specs.
- Keep spec, model, tests, and sec in sync on every PR (see [docs/trinity-review.md](../docs/trinity-review.md)).

## Adding a new library

1. Create `lib/<name>/spec/SPEC.md` with purpose, scope, and dependencies.
2. Add minimal model, test, and sec stubs so the trinity is non-empty.
3. Open a PR; the trinity review automation will verify all four artifacts move together.
