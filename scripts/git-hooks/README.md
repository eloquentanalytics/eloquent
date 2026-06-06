# scripts/git-hooks/

Repo-tracked git hooks. Pointed at by `core.hooksPath` so they live in source
control rather than the un-tracked `.git/hooks/`.

## Install / reinstall

```
bash scripts/install-git-hooks.sh
```

Idempotent. Sets `core.hooksPath` to `scripts/git-hooks` and ensures every
hook in this directory is executable. Run it after fresh clones.

## What's here

### `pre-commit`

Enforces the one-frozen-unit-per-commit discipline.

A **frozen unit** is any directory that contains a `.frozen` marker file
(commit it to make it a unit). The hook only counts units present at HEAD,
not in the working tree, so a commit that creates a new `.frozen` marker
is not penalized for "touching the new unit" during the same commit it
establishes.

Files outside every frozen unit (top-level configs, scripts, package
metadata, dot-files, READMEs) are **unconstrained** and may accompany any
single-unit commit.

To list every tracked unit:

```
git ls-tree -r --name-only HEAD | grep '/\.frozen$'
```

To make a new directory a frozen unit:

```
touch lib/<svc>/<dir>/.frozen
git add lib/<svc>/<dir>/.frozen
git commit -m "infra: mark <svc>/<dir> as a frozen unit"
```

To bypass (use sparingly — e.g. emergency revert):

```
git commit --no-verify
```

### Adding more hooks

Drop the file in this directory, make it executable, and `install-git-hooks.sh`
will pick it up automatically.
