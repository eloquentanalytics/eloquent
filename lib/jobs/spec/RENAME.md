# RENAME.md — migrating `lib/complete` to `lib/jobs`

Migration plan for the impl phase of the complete→jobs rename. The spec
in this directory (`SPEC.md`, `web-agent.md`, `web-human.md`) leads; the
running service stays `lib/complete` (frozen triple) until the steps
below land. The `complete` name is being freed for a new orchestrator
service that will layer on top of this job board.

**Invariant: zero contract change.** Routes (`/v1/jobs/*`,
`POST /v1/chat/completions`, `/v1/admin/*`, `/health`), status codes,
body shapes, auth behavior, the job state machine, and the audit
vocabulary are byte-identical before and after. Anything in this plan
that would change a wire shape is a bug in the plan.

---

## 1. Name map

| Dimension              | Old                                  | New                                |
|------------------------|--------------------------------------|------------------------------------|
| Directory              | `lib/complete`                       | `lib/jobs`                         |
| npm package name       | `eloquentcomplete`                   | `eloquentjobs`                     |
| Postgres schema        | `complete`                           | `jobs`                             |
| Postgres role          | `complete`                           | `jobs`                             |
| Canonical origin       | `complete.eloquentanalytics.com`     | `jobs.eloquentanalytics.com`       |
| Compose service name   | `complete`                           | `jobs`                             |
| Container name         | `eloquent-complete-1`                | `eloquent-jobs-1`                  |
| `ELOQUENT_SERVICE`     | `complete`                           | `jobs`                             |
| Service display name   | `Eloquent Complete`                  | `Eloquent Jobs`                    |
| Sibling env vars       | `COMPLETE_BASE_URL`, `COMPLETE_API_KEY`, `COMPLETE_SPECIALIST_ID` | `JOBS_BASE_URL`, `JOBS_API_KEY`, `JOBS_SPECIALIST_ID` |
| Droplet `.env` vars    | `COMPLETE_DATABASE_URL`, `ELOQUENT_API_KEY__COMPLETE`, `ACCOUNT_API_KEY__COMPLETE` | `JOBS_DATABASE_URL`, `ELOQUENT_API_KEY__JOBS`, `ACCOUNT_API_KEY__JOBS` |
| Own-origin env var     | `BASE_URL` / `COMPLETE_BASE_URL` (in `src/main.ts`) | `BASE_URL` / `JOBS_BASE_URL`       |
| sessionStorage key     | `eq_complete_api_key`                | `eq_jobs_api_key`                  |

Unchanged on purpose: route paths, the `eqk-` key prefix, the
`x-eq-job-id` / `x-eq-correlation-id` / `x-eq-cache` headers, the §8
tool names (`complete_chat` describes the action — completing a chat —
not the service; it stays), table names (`jobs`, `audit_events`),
status enum values, audit `event_type` strings, `MASTER_CALLER_SPECIALIST_ID`,
`ACCOUNT_*` vars, and all timing knobs (`JOB_*`, `KEY_CACHE_TTL_MS`,
`RATE_LIMIT_*`).

---

## 2. Reference inventory (greps run 2026-06-12 at current main)

Every hit is listed with what to do about it. Grep terms:
`eloquentcomplete`, `COMPLETE_BASE_URL` (and the other `COMPLETE_*` /
`*__COMPLETE` vars), `complete.eloquentanalytics.com`, `lib/complete`,
plus the compose/entrypoint service-name `complete` and the
`Eloquent Complete` display string.

### 2.1 The service itself (moves wholesale)

| File | Action |
|------|--------|
| `lib/complete/**` (entire tree) | `git mv lib/complete lib/jobs`. One commit, no content edits, so git tracks the rename. |
| `lib/jobs/package.json` | `"name": "eloquentcomplete"` → `"eloquentjobs"`. |
| `lib/jobs/package-lock.json` | regenerate (`npm install`) so the root `name` fields match. |
| `lib/jobs/src/main.ts` | reads `BASE_URL` / `COMPLETE_BASE_URL` for the canonical origin and defaults to `https://complete.eloquentanalytics.com` — switch to `JOBS_BASE_URL` + `https://jobs.eloquentanalytics.com`. Keep reading `COMPLETE_BASE_URL` as a logged-deprecation fallback for one release (see §6). |
| `lib/jobs/src/surfaces-mount.ts` | `Eloquent Complete` serviceName, `complete.eloquentanalytics.com` default origin, `eloquentcomplete` comment → jobs equivalents. |
| `lib/jobs/src/read-tools.ts` | doc comment names the import path `eloquentcomplete/read-tools` → `eloquentjobs/read-tools`. |
| `lib/jobs/src/server.ts`, `src/observability/trace.ts` | `Eloquent Complete` display strings → `Eloquent Jobs`. |
| `lib/jobs/src/web/agent/index.html`, `src/web/human/index.html` | `<h1>`/`<title>` "Eloquent Complete — …" → "Eloquent Jobs — …"; sessionStorage key `eq_complete_api_key` → `eq_jobs_api_key`. |
| `lib/jobs/src/worker-sdk.ts` | default base URL `complete.eloquentanalytics.com` → `jobs.eloquentanalytics.com`. |
| `lib/jobs/scripts/smoke-job-board.mjs` | `COMPLETE_BASE_URL` env read + production URL → `JOBS_BASE_URL` + new origin. |
| `lib/jobs/spec/*` | this directory replaces the old spec set; the legacy `TECHNICAL_SPECIFICATION.md`, `IMPLEMENTATION_GUIDE.md` move along and keep their historical references (annotate, don't rewrite history). |
| `lib/jobs/test/**` | display-string assertions (`Eloquent Complete` in `test/unit/surfaces.test.ts`, `test/unit/web/agent.test.ts`) and any env-var fixture names update with src in the same trinity cycle (spec→test→src order still applies inside the renamed service). |
| `lib/jobs/CLAUDE.md` | service description, env list (`COMPLETE_BASE_URL` → `JOBS_BASE_URL`), key paths. Docs commit, outside the frozen triple. |
| `lib/jobs/.claude/skills/deploy.md`, `.claude/skills/diagnose-failure.md` | production URL, container name, compose service name. |
| `lib/jobs/db/eloquentcomplete-bootstrap.sql` | legacy file from the pre-monorepo bootstrap; delete (superseded by `db/bootstrap.sql`) or annotate as historical. Prefer delete — it provisions a role that no longer matches anything. |

### 2.2 Database (shared `db/` + live clusters)

| File / system | Action |
|------|--------|
| `db/bootstrap.sql` | role `complete` → `jobs`; schema `complete` → `jobs`; `complete_pw` psql var → `jobs_pw`; the `roles` array entry; the cross-schema grant block granting `account` SELECT to `complete` (already dead per SPEC.md §1.2 — take the rename as the moment to drop it rather than porting it); header comment about the old `eloquentcomplete` rename. |
| **New** `db/rename-complete-to-jobs.sql` | modeled on the existing `db/rename-complete.sql`: `ALTER ROLE complete RENAME TO jobs; ALTER SCHEMA complete RENAME TO jobs; ALTER ROLE jobs SET search_path = jobs, public;` — idempotent, guarded, run once as superuser against both local `dial` and the managed prod cluster. Unlike the 2025 rename, the schema is NOT empty this time: `jobs` and `audit_events` tables ride along with the `ALTER SCHEMA`, which is metadata-only and safe. Role password survives a role rename. |
| `db/rename-complete.sql` | historical artifact of the `eloquentcomplete`→`complete` rename; leave as-is (it is documented history), add a header line pointing at the new script. |
| `db/migrate-to-account.sql` | historical (`FROM eloquentcomplete.api_keys`); leave as-is. |
| Local Postgres (`dial`) | run the new rename script once, then re-run `bootstrap.sql` with `-v jobs_pw=…`. |
| Managed prod cluster | same two steps via the admin URI (see `ENVIRONMENT.md`). Update the service's `DATABASE_URL` to `user=jobs` afterwards. |
| Root `CLAUDE.md` | bootstrap invocation (`-v complete_pw=` → `-v jobs_pw=`), schema list, per-service dev notes. |

### 2.3 Container plumbing

| File | Action |
|------|--------|
| `docker-compose.yml` | service block `complete:` → `jobs:`; `ELOQUENT_SERVICE: complete` → `jobs`; `BASE_URL` → `https://jobs.eloquentanalytics.com`; `DATABASE_URL: ${COMPLETE_DATABASE_URL}` → `${JOBS_DATABASE_URL}`; `ELOQUENT_API_KEY: ${ELOQUENT_API_KEY__COMPLETE}` → `__JOBS`; `ACCOUNT_API_KEY: ${ACCOUNT_API_KEY__COMPLETE}` → `__JOBS`; caddy `depends_on: - complete` → `- jobs`; the three sibling blocks (`polls`, `lookup`, `list`) `COMPLETE_BASE_URL: http://complete:3000` → `JOBS_BASE_URL: http://jobs:3000` (plus their `COMPLETE_API_KEY`/`COMPLETE_SPECIALIST_ID` lines); header comment naming `CONTAINER_NAME=eloquent-complete-1`. |
| `docker/entrypoint.sh` | `complete)` case → `jobs)` with `cd /app/lib/jobs`; the error-message service list. |
| `Dockerfile` | `COPY lib/complete/package.json …` and `RUN cd lib/complete && npm ci` / `npm run build` lines → `lib/jobs`; the build-order comment. |
| `Caddyfile` | add `jobs.eloquentanalytics.com { reverse_proxy jobs:3000 }`; keep `complete.eloquentanalytics.com` proxying to the same container for the compat window (§6), then remove it when the orchestrator claims the name. |
| `deploy/env.example` | `COMPLETE_DATABASE_URL` → `JOBS_DATABASE_URL`; `ELOQUENT_API_KEY__COMPLETE` → `__JOBS`; `ACCOUNT_API_KEY__COMPLETE` → `__JOBS`; comments mentioning complete's key store and `FOO__<SVC>__COMPLETE` pattern. |

### 2.4 Sibling services (each its own frozen triple — separate impl agents)

| Service | Files | Action |
|---------|-------|--------|
| `lib/lookup` | `src/lib/complete-client.ts`, `src/app.ts`, `src/service.ts`, `src/config.ts`, `test/_fake-complete.ts`, `spec/SPEC.md` (env table rows `COMPLETE_BASE_URL`/`COMPLETE_API_KEY`, references §), `.env.example` if present | rename env vars to `JOBS_*`; rename `complete-client.ts` → `jobs-client.ts` and `_fake-complete.ts` → `_fake-jobs.ts` (types `CompleteClient` → `JobsClient` etc.); spec references `lib/complete/spec/SPEC.md` → `lib/jobs/spec/SPEC.md`. Spec→test→src order within the service. |
| `lib/list` | `src/lib/complete-client.ts` (the inline fan-out caller), `src/app.ts`, `src/service.ts` (fan-out + `have_complete_base_url` log field + `completeBaseUrl` config field), `src/config.ts`, `test/_fake-complete.ts`, `spec/SPEC.md` (env table, references), `.env.example` (`COMPLETE_BASE_URL=`) | same treatment as lookup. |
| `lib/polls` | `src/config.ts` (`COMPLETE_BASE_URL: required(…)`), `src/lib/eloquent-queue-client.ts` (points at `/v1/queue/*` — **stale paths that predate the job board**; flag to architect rather than silently renaming a broken client), `src/lib/model-registry.ts` (`/v1/models`), `.env.example` | rename the env var; file a separate task for the dead `/v1/queue` client instead of folding a behavior fix into the rename. |
| `lib/pools` (Go mac-cli) | `src/mac-cli/internal/complete/client.go` (package `complete`, comments, error strings), `src/mac-cli/internal/config/config.go` (`complete_base_url` JSON key, `defaultCompleteURL = "https://complete.eloquentanalytics.com"`) | package `complete` → `jobs`, JSON config key `complete_base_url` → `jobs_base_url` (accept the old key on read for existing on-disk configs), default URL → new origin. |
| `lib/pools` (Swift desktop) | `src/desktop/Sources/EloquentPool/Daemon/PollingDaemon.swift` (`completeBaseURL` config property + four endpoint builders), `src/desktop/README.md` | property rename `completeBaseURL` → `jobsBaseURL`; default origin. |
| `lib/pools` specs | `spec/SPEC.md` (~8 references to `lib/complete`, `COMPLETE_BASE_URL`), `spec/desktop-app.md` (origin + path references) | spec-layer commits in pools. |
| `lib/ads` | `spec/SPEC.md` (env table `COMPLETE_BASE_URL` default `http://complete:3000`, dependency table row `complete.eloquentanalytics.com`, references) | spec-only today (ads has no src yet). |
| `lib/agents` | `spec/SPEC.md` (two references), `test/routes-agents.test.ts` (comment) | reference updates. |
| `lib/models` | `spec/SPEC.md` (worker-pull protocol references, `lib/complete/src/worker-sdk.ts` pointer) | reference updates. |
| `lib/tail` | `spec/SPEC.md` (sibling reference) | reference update. |
| `lib/surfaces` | `examples/agent-home.html`, `examples/render-agent-home.ts` (`complete.eloquentanalytics.com` sample origin, "Eloquent Complete" sample profile) | example-data updates. |

### 2.5 Repo-level docs and skills

| File | Action |
|------|--------|
| `README.md` | service table row, `ELOQUENT_SERVICE=complete` line, env table `COMPLETE_BASE_URL`, `cd lib/complete` quickstart. |
| `CLAUDE.md` (root) | bootstrap psql vars, schema list, `lib/complete` dev recipe, "production complete (`complete.eloquentanalytics.com`)" guidance. |
| `ENVIRONMENT.md` | `lib/complete` references (incl. the `BRAVE_API_KEY` note pointing at `lib/complete/dev/SEARCH.md`). |
| `LEGAL_MODEL.md` | `lib/complete` reference. |
| `dev/STACK.md`, `dev/DATA_MODEL.md` | schema/role naming text, historical rename notes (extend the history: `eloquentcomplete` → `complete` → `jobs`). |
| `dev/SERVICE_ACTIVATION.md` | activation examples use `complete` as the worked example throughout (service name, import path, origin). |
| `dev/AGENT_ORCHESTRATION_IMPLEMENTATION_PLAN.md`, `dev/MONOREPO_SPEC.md` | `lib/complete` references; MONOREPO_SPEC's aspirational `ELOQUENT_COMPLETE_MODE/_URL/_TOKEN` block is historical — annotate, don't rename. |
| `.claude/skills/push-to-production/SKILL.md` | test-matrix row, image list, smoke command path, service/host/container table row. |
| Taskwarrior | tasks referencing the `complete` epic (task 34 etc.) keep their history; new rename tasks go under a fresh `jobs` umbrella task. |

### 2.6 Out of scope for the rename

- `lib/polls/.cursor/skills/*`, `lib/polls/CLAUDE.md`, `lib/polls/dev/SECURITY_ISSUES.md` — their `*_COMPLETE_SUCCESS_CRITERIA.md` strings are polls-internal filenames ("complete" the adjective), not this service.
- `dev/MONOREPO_SPEC.md` `ELOQUENT_COMPLETE_*` — pre-implementation sketch, annotate only.
- The §8 tool name `complete_chat` — kept (see §1).
- `db/rename-complete.sql`, `db/migrate-to-account.sql` — frozen history.

---

## 3. Order of operations

Phases are separate PRs; each service's changes follow spec→test→src
within its own triple. Phase boundaries are chosen so that the tree
builds and deploys at every merge.

1. **Spec (this PR).** `lib/jobs/spec/` lands. No code moves.
2. **Service move.** One PR on the service itself:
   a. `git mv lib/complete lib/jobs` (pure-rename commit).
   b. spec commit: delete the superseded `lib/jobs/spec/SPEC.md`
      content conflict (the moved-in old spec files are replaced by the
      Phase-1 files; keep `TECHNICAL_SPECIFICATION.md` /
      `IMPLEMENTATION_GUIDE.md` as legacy).
   c. test commit: update display-string and env-var assertions.
   d. src commit: package name, env reads (`JOBS_BASE_URL` with
      `COMPLETE_BASE_URL` fallback), origins, web-shell strings,
      sessionStorage key.
   e. docs commit: `lib/jobs/CLAUDE.md`, service skills.
3. **Shared plumbing.** Same PR or immediately after: `Dockerfile`,
   `docker/entrypoint.sh`, `docker-compose.yml`, `Caddyfile` (add
   `jobs.` vhost, keep `complete.` aliased), `deploy/env.example`,
   `db/bootstrap.sql`, new `db/rename-complete-to-jobs.sql`. Compose
   keeps working against the renamed directory only after entrypoint +
   Dockerfile agree, hence same PR as Phase 2 if CI builds images.
4. **Siblings.** One impl agent per service: lookup, list, polls,
   pools (Go + Swift), then the spec-only services (ads, agents,
   models, tail, surfaces examples). Each renames its `JOBS_*` env
   vars and its client file. Compose in Phase 3 must not flip the
   sibling env-var names before this phase lands — to decouple, Phase 3
   passes **both** `COMPLETE_BASE_URL` and `JOBS_BASE_URL` to siblings,
   and Phase 4 drops the old one per service.
5. **Repo docs.** README, root CLAUDE.md, ENVIRONMENT.md, dev/*,
   push-to-production skill.
6. **Deploy** (manual, per ENVIRONMENT.md rsync flow):
   a. DNS first: create `jobs.eloquentanalytics.com` A record →
      droplet IP, `proxied: false` (Caddy does HTTP-01), via the
      Cloudflare API token in `.env.local`.
   b. SSH to the droplet; edit `/opt/eloquent/.env`: rename
      `COMPLETE_DATABASE_URL` → `JOBS_DATABASE_URL` (value's user
      changes after step d), `ELOQUENT_API_KEY__COMPLETE` →
      `ELOQUENT_API_KEY__JOBS`, `ACCOUNT_API_KEY__COMPLETE` →
      `ACCOUNT_API_KEY__JOBS`. Same secrets, new names.
   c. rsync the checkout to `/opt/eloquent` per ENVIRONMENT.md.
   d. Stop the complete container; run
      `db/rename-complete-to-jobs.sql` against the managed cluster as
      admin; update `JOBS_DATABASE_URL` to `user=jobs`.
   e. `docker compose build && docker compose up -d` — the old
      `complete` compose service disappears, `jobs` appears
      (`eloquent-jobs-1`). **Recreate** caddy (bind-mounted Caddyfile
      gets a fresh inode after rsync — see ENVIRONMENT.md).
   f. Verify: `GET https://jobs.eloquentanalytics.com/health` is 200
      with `db: "ok"`; the aliased
      `https://complete.eloquentanalytics.com/health` matches; run
      `node lib/jobs/scripts/smoke-job-board.mjs` against prod;
      confirm polls/lookup/list containers came up healthy with the
      new internal origin `http://jobs:3000`.
7. **Compat retirement** (separate, scheduled): drop the `complete.`
   Caddy vhost and the `COMPLETE_BASE_URL` fallback read once (a) all
   sibling deployments and any external worker configs (pools mac-cli
   JSON configs in the field carry `complete_base_url` + the old
   origin) have rolled, and (b) the orchestrator project is ready to
   claim the `complete` name. The DNS record itself transfers to the
   orchestrator rather than being deleted.

---

## 4. Verification checklist (per phase)

- Phase 2/3: `npm test` + `npm run test:integration` in `lib/jobs`
  green; `docker compose config` resolves; local boot
  (`cd lib/jobs && npm start`) serves `/health`, `/openapi.json`, `/`,
  `/app/`, and the smoke script passes against local Postgres after
  the local `dial` rename.
- Phase 4: each sibling's own test suite green; lookup/list assessment
  paths exercised against a local jobs instance.
- Phase 6: prod health + smoke as in step 6f; `psql \dn` on the
  managed cluster shows `jobs` and no `complete`;
  `SELECT count(*) FROM jobs.jobs` matches the pre-rename count.
- Greps return empty (excluding `db/rename-*.sql`,
  `db/migrate-to-account.sql`, dev-doc history annotations, and the
  polls `*_COMPLETE_SUCCESS_CRITERIA` false positives):
  `git grep -l eloquentcomplete`, `git grep -l COMPLETE_BASE_URL`,
  `git grep -l complete.eloquentanalytics.com`,
  `git grep -l lib/complete`.
