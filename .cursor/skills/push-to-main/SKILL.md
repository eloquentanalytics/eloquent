---
name: push-to-main
description: Guard pushes to main in the Eloquent monorepo so a single push only changes one service under lib/. Use before pushing to main, when the user asks to push, or when reviewing whether a set of commits is safe to push.
---

# push-to-main

Enforce the monorepo rule that a push to main may change only one service. The commits being pushed must touch at most one `lib/<service>/` folder. Changes outside `lib/` (root config, `dev/`, `scripts/`, `.cursor/`) are shared infrastructure and are allowed alongside a single service or on their own.

## Workflow

1. Run the guard from the repo root:

```bash
.cursor/skills/push-to-main/scripts/check.sh
```

2. Read the exit code, do not just skim the output.
   - Exit 0 means the push is allowed. Proceed.
   - Exit 1 means it touches more than one service. Stop and do not push.
   - Exit 2 means the push range could not be determined (no upstream or `origin/main`). Resolve that first, then re-run.

3. On exit 0, push:

```bash
git push origin HEAD:main
```

4. On exit 1, do not push. Report which services were touched (the script lists them) and tell the user to split the work so each push changes a single service. Splitting per service is exactly what `scripts/scope.sh` is for. Do not work around the guard by amending history or force-pushing.

## What the check inspects

It diffs every commit on `HEAD` that `origin/main` does not already have, collects the distinct `lib/<service>` folders in that diff, and refuses when the count is two or more. It is the runtime mirror of the commit-time `scripts/scope.sh` lock, so a slip past one wall still gets caught at the other.

If a `.scope` file is present and the changed service differs from the active scope, the script prints an advisory note but still allows the push. That mismatch usually means the scope was cleared mid-task, so mention it to the user rather than blocking on it.
