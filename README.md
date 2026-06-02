# eloquent monorepo

A "mono micro repo": one git repository holding several independent Eloquent services. Each service keeps its own `package.json`, dependencies, build, and tests. They live side by side under `lib/` but stay loosely coupled, so a service can still be reasoned about (and deployed) on its own.

## Layout

```
eloquent/
  lib/
    polls/      # from eloquentpoll      (poll API, drizzle, hono)
    complete/   # from eloquentcomplete  (completion service)
    surfaces/   # from eloquentsurfaces  (agent-facing surfaces lib)
  scripts/
    scope.sh    # focus the repo on one service
  .gitignore    # global ignores + managed scope block
  .scope        # records the active scope (generated)
```

Every service is self contained. To work inside one, change into its directory and use its own scripts:

```bash
cd lib/polls
npm install
npm run dev
```

## Scoping a work session

The first thing you do when picking up a service is lock the repo to that scope. This rewrites the managed block in the root `.gitignore` so every other `lib/*` service is ignored, and it flags those services `--skip-worktree` in the git index so already tracked files in them cannot be staged either. The result: while you are scoped to `polls`, git will not let changes to `complete` or `surfaces` sneak into a commit.

```bash
scripts/scope.sh polls      # focus on lib/polls
scripts/scope.sh --status   # show what is active
scripts/scope.sh --list     # list services
scripts/scope.sh --clear    # unlock everything again
```

Switching scope is just running the command again with a different name. Clearing it restores full write access across all services. The `.scope` file at the root always reflects the current state.

A note on why this uses two mechanisms rather than one. The `.gitignore` block alone stops brand new files in other services from being committed, but git ignores `.gitignore` rules for files it already tracks. The `--skip-worktree` flag covers that gap, so the lock holds whether or not the other service has been committed yet.

## Adding another service

Copy the source into a new `lib/<name>/` directory, leaving out `node_modules`, `dist`, build artifacts, and real `.env` files. Keep the service's own `package.json`, `tsconfig.json`, and `.gitignore`. The nested `.gitignore` files keep working because git applies them per directory. Once the folder exists, `scripts/scope.sh <name>` will recognize it automatically.

## What was excluded during import

The import kept source, tests, configs, docs, and `.env.example` templates. It dropped `node_modules`, `dist`, `test-results`, `traces`, `dump.rdb`, TypeScript build info, and the real secret files (`.env`, `.env.local`, `.env.production`). Run `npm install` inside a service to rebuild its `node_modules`.
