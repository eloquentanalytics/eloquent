---
description: Apply pending production database-change tasks (Taskwarrior +dbchange) against the managed Postgres using an off-disk admin/DDL key that is never written to disk. Use when the user says "apply the db changes", "run the pending migrations on prod", "apply +dbchange tasks", or "migrate prod Postgres".
disable-model-invocation: true
allowed-tools: Read Bash(task *) Bash(git *) Bash(ls *) Bash(cat db/*) Bash(ssh *) Bash(bash ${CLAUDE_SKILL_DIR}/scripts/*)
---

# DB Changes — apply pending +dbchange tasks with the off-disk admin key

Apply pending production **database-change** tasks against the managed
Postgres (`eloquent-db`, DB `eloquent`). Each such task is tracked in
Taskwarrior with the **`+dbchange`** tag and names the migration file(s)
or DDL it needs run. This skill is the **only** path in the normal
workflow that uses a write/DDL credential against prod — every other
session uses a read-only credential and must never mutate prod schema.

The admin/DDL key is supplied **at runtime** (env var or stdin) and held
**in process memory only**. It is never written to disk, never echoed,
never recorded in a task annotation, log, or transcript.

---

## HARD safety rules — read before doing anything

These are not negotiable. If any of them cannot be satisfied, **abort
and tell the user** — do not improvise a workaround.

1. **Never persist the admin key.** Not to a file, not to any `.env` /
   `.env.local` / `.env.production`, not to the repo, not to a task
   annotation, not to a log line, not into the chat transcript. The key
   lives in a shell variable for the duration of a single `psql`
   invocation and is gone when the shell exits.

2. **Never echo or print the key.** Do not `echo "$PROD_DB_ADMIN_URI"`,
   do not include it in a command you narrate, do not paste a
   connection string that embeds the password. When you must show a
   command for transparency, show it with the secret **redacted**
   (`postgresql://migrator:***@.../eloquent`).

3. **The default prod credential is read-only.** Per the credential
   split (Taskwarrior `prod_postgres_creds_admin_key`), the connection
   string in any committed file or `.env` is a **read-only** role
   (USAGE+SELECT only, no INSERT/UPDATE/DELETE/DDL anywhere). It cannot
   run these migrations and you must not try to make it. The write/DDL
   key (`doadmin`, or a dedicated `migrator` role) lives **off-disk** —
   macOS Keychain or a gitignored file under `~/.config`. `ENVIRONMENT.md`
   records its **location, not its value**.

4. **Never fall back to a persisted credential.** If the admin key is
   not provided at runtime, **abort**. Do not read it from `.env`, do
   not pull a doadmin URI out of a committed file, do not reach for the
   read-only string and hope. No key at runtime → no migration.

5. **Show before you run.** Display the exact migration file(s) / DDL
   for each task and get explicit user confirmation before applying.
   No silent application.

6. **Reference tasks by UUID or description, never numeric id.** Task
   ids renumber as tasks complete (see repo `CLAUDE.md`). Match on the
   UUID or the description-prefix slug, never a remembered number.

---

## Step 1 — Scan for pending change tasks

List every pending task tagged `+dbchange`:

```bash
bash ${CLAUDE_SKILL_DIR}/scripts/list-dbchange-tasks.sh
```

(This is a read-only Taskwarrior query — it holds no secrets. It wraps
`task status:pending +dbchange project:eloquent` and dumps each task's
UUID, description, and annotations so you can see the migration plan.)

If there are no pending `+dbchange` tasks, stop and report "nothing to
apply" — there is no reason to ask for the admin key.

Capture, for each candidate:

- its **UUID** and description slug (e.g. `apply_surfaces_catalog_jobs_rename_prod`),
- the **migration file(s) / DDL** it names, **in order** (annotations
  usually state the exact order, e.g. *"Order: db/rename-complete-to-jobs.sql,
  then db/bootstrap.sql, then db/surfaces-catalog.sql"*),
- any **preconditions** the annotation calls out (e.g. *"needs
  surfaces_pw + a SURFACES_DATABASE_URL in the Droplet .env"*).

---

## Step 2 — Show what each task will run

For each candidate task, **before touching prod**, show the user the
exact change. Reference the task by **description + UUID**, never id.

1. Confirm every named migration file exists in the working tree:

   ```bash
   ls -l db/<file>.sql
   ```

   A `+dbchange` task may reference a migration that **does not exist
   yet** (the task was filed ahead of the file landing — e.g. a
   forward reference to `db/surfaces-catalog.sql`). If a named file is
   missing, **do not invent it and do not skip it silently** — report
   the missing file, mark that task as blocked-pending-file, and move
   on. Do not run a partial ordered sequence that depends on the
   missing step.

2. Show the DDL/migration body so the user sees precisely what runs:

   ```bash
   cat db/<file>.sql
   ```

3. Summarize, in plain language, what it changes (new schema, renamed
   schema, new tables, role/grant changes, etc.) and note that
   `db/bootstrap.sql` is idempotent and consumes per-role password
   `-v` vars (`-v surfaces_pw="'…'"` etc. — those passwords are NOT
   secrets you persist; pass them at invocation the same way as the
   admin URI, or source them from the Droplet `.env` on the box).

Get explicit confirmation to proceed with this task's migration(s).

---

## Step 3 — Obtain the admin key at runtime (off-disk only)

Ask the user to supply the write/DDL connection string **now**, one of
two ways. **Never read it from a committed file or any `.env`.**

**Preferred — env var, set for this command only** (it is exported into
the process, not written anywhere):

```bash
# The user pastes this in THEIR shell, or sets it just-in-time. The
# value never appears in a file you write or a command you echo.
export PROD_DB_ADMIN_URI='postgresql://migrator:***@eloquent-db-do-user-...:25060/eloquent?sslmode=require'
```

**Or — stdin prompt** (the value is read into a memory variable and is
never displayed):

```bash
read -rs -p "Paste prod admin/DDL connection URI (input hidden): " PROD_DB_ADMIN_URI
echo   # newline only; never echo the value
```

If neither is provided, **abort** (rule 4). Do not substitute the
read-only string or a doadmin URI from disk.

If the off-disk key location is unknown, point the user at
`ENVIRONMENT.md` (it records *where* the admin credential lives —
Keychain / `~/.config` — not the secret) and the
`prod_postgres_creds_admin_key` runbook, then stop.

---

## Step 4 — Apply the migration with the in-memory key

There is **no `psql` on the laptop** — run it on the Droplet inside a
throwaway `postgres:16` container, or pipe the local `.sql` over SSH.
Pass the admin URI from the shell variable so it stays in memory only;
never bake it into a string you log.

Apply each migration file the task names, **in the stated order**, e.g.:

```bash
# admin URI comes from the in-memory var; -i streams the local file in.
# The URI is passed as a positional arg to psql inside the container and
# is never written to disk on the Droplet.
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 \
  "docker run --rm -i postgres:16 psql '$PROD_DB_ADMIN_URI' -v ON_ERROR_STOP=1" \
  < db/<file>.sql
```

For `db/bootstrap.sql`, add the per-role password vars the task calls
out (still passed at invocation, never persisted):

```bash
ssh -i ~/.ssh/eloquent_do root@161.35.130.140 \
  "docker run --rm -i postgres:16 psql '$PROD_DB_ADMIN_URI' \
     -v ON_ERROR_STOP=1 \
     -v polls_pw=\"'…'\" -v jobs_pw=\"'…'\" -v account_pw=\"'…'\" \
     -v agents_pw=\"'…'\" -v models_pw=\"'…'\" -v tail_pw=\"'…'\" \
     -v lookup_pw=\"'…'\" -v list_pw=\"'…'\" -v surfaces_pw=\"'…'\"" \
  < db/bootstrap.sql
```

Notes:

- `bootstrap.sql` is idempotent; `rename-*.sql` migrations are
  one-shot — run them only when the precondition holds (e.g. a
  `complete` schema still present and no `jobs` schema yet). Verify
  state with a read first if unsure:
  `… psql '$PROD_DB_ADMIN_URI' -c '\dn'` (schema list) — redact the URI
  when you narrate it.
- Stop on the first error (`ON_ERROR_STOP=1` / `\set ON_ERROR_STOP on`).
  Do not press on to later files in the ordered sequence if an earlier
  one failed.
- The moment the migrations finish, **unset the key**:

  ```bash
  unset PROD_DB_ADMIN_URI
  ```

---

## Step 5 — Mark the task done (record WHAT ran, never the key)

On success, record what was applied and close the task — **by UUID**,
not id. Annotate with the migration files and outcome only. **The
annotation must never contain the connection string, password, or any
fragment of the admin key.**

```bash
# UUID captured in Step 1 — never a numeric id (ids renumber).
task <uuid> annotate "applied $(date +%F): db/rename-complete-to-jobs.sql, db/bootstrap.sql, db/surfaces-catalog.sql — prod now has jobs + surfaces schemas, complete schema renamed."
task <uuid> done
```

If only part of an ordered sequence ran (e.g. a later file was missing
or a step failed), **do not** mark the task done. Annotate what ran and
what is still outstanding, leave it pending, and report.

---

## Companion: the credential-split runbook

This skill is one half of a two-part model:

- **Read-only default** — the connection string in any `.env` / committed
  file is a prod **read-only** role (USAGE+SELECT everywhere, no writes,
  no DDL). Normal coder/architect/impl sessions use it for debugging and
  can never mutate prod.
- **Off-disk admin key** — the write/DDL credential (`doadmin` or a
  dedicated `migrator` role) lives outside the repo (Keychain /
  `~/.config`), supplied just-in-time. **This skill is the only consumer
  of it.**

Both halves are the `prod_postgres_creds_admin_key` Taskwarrior task /
runbook. **Creating the read-only role itself is a one-time admin-key
operation** — it is run once, with the off-disk admin key (the same way
this skill applies any other DDL), to provision the read-only role and
its grants on the managed cluster. After that, day-to-day sessions hold
only the read-only string and this skill is invoked whenever a
`+dbchange` task needs to mutate prod schema.

---

## Convention for filing change tasks

Any task that mutates a **prod** schema is tagged **`+dbchange`**
(hyphen-free, so `task add +dbchange …` works at create time — see the
hyphenated-tag gotcha in repo `CLAUDE.md`). Put the migration plan in
**annotations** (file order + preconditions), keep the description a
one-line slug, and depend on `prod_postgres_creds_admin_key` so the task
stays blocked until the credential split exists. Remember `task help add`
— never `task add --help` (that creates a task literally named `--help`).
