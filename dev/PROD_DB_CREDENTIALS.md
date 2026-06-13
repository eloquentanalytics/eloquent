# Production database credentials

Production Postgres has two credentials with different powers, and the split is
the whole point: the credential a normal coder session or a `.env` file uses
against prod is **read-only**, and writes/DDL require a **separate admin key the
normal session never holds**. This doc is the operational model. It records
*where* the admin credential lives, never the secret itself.

The cluster itself (id, host, port, `eloquent` database, `doctl databases`
plumbing) is in `ENVIRONMENT.md` under *Postgres (DO managed)*. This doc is only
about who connects with what.

## The two credentials

| | `readonly` (default) | admin / DDL |
|---|---|---|
| Used by | every normal session, anything that reads prod for debugging, any `.env` that points at prod | the `db-changes` skill only |
| Powers | `USAGE` + `SELECT` on all nine service schemas; nothing else | write + DDL on the service schemas |
| Lives | conn string may sit in a `.env` — it is harmless, it cannot mutate | OFF-REPO: macOS Keychain or a gitignored file under `~/.config`. **Never** in `.env` / `.env.local` |
| Provisioned by | `db/prod-readonly-role.sql` | `db/bootstrap.sql` (service roles) + the admin key chosen below |

The nine schemas are the ones `db/bootstrap.sql` provisions: `polls`, `jobs`,
`account`, `agents`, `models`, `tail`, `lookup`, `list`, `surfaces`.

## `readonly` is the default prod credential

When a session needs to look at production data — debugging a job that wedged,
checking what account actually wrote, confirming a migration landed — it
connects as `readonly`. That connection string is what a prod-pointed `.env`
carries. It is deliberately boring to leak: `readonly` can `SELECT` from any
service schema and can do nothing else. No `INSERT`/`UPDATE`/`DELETE`, no
`CREATE TABLE`, no `DROP`, no schema ownership, no membership in any service
role. If a session tries to write through it, Postgres rejects the statement.
That rejection is the guardrail, not a convention someone has to remember.

Build the conn string from the cluster host in `ENVIRONMENT.md` with the
`readonly` user and its password:

```
postgresql://readonly:<readonly_pw>@eloquent-db-do-user-38131214-0.j.db.ondigitalocean.com:25060/eloquent?sslmode=require
```

## The admin credential lives off-repo

Writes and schema changes go through a credential that is **never written to
disk inside the repo and never put in any `.env`**. It lives in one of:

- the macOS **Keychain** (e.g. `security add-generic-password -a eloquent -s prod-db-admin -w`), or
- a **gitignored file under `~/.config`** (e.g. `~/.config/eloquent/prod-db-admin.url`, mode `600`).

`ENVIRONMENT.md` should record the **location** — which Keychain item, or which
path — and nothing more. The secret is fetched from that location at the moment
it is needed and not before.

### Which role is the admin credential: `migrator`, not `doadmin`

**Use a dedicated least-privilege `migrator` role, not the `doadmin`
superuser.** `migrator` is a login role with write + DDL on the nine service
schemas (it can be a member of each service owner role, or own a parallel grant
set) and **no superuser bit** — it cannot create/drop databases, manage other
roles, alter cluster config, read `pg_authid`, or touch another tenant's data on
the managed cluster.

Why not `doadmin`:

- **Blast radius.** `doadmin` is the managed-cluster superuser. A skill that
  holds it can do anything to the whole cluster, not just apply a migration to
  the `eloquent` database. `migrator` is scoped to exactly the job —
  schema-qualified write + DDL — and a mistake or a leaked key is contained to
  the service schemas.
- **It matches the invariant we already enforce.** The platform rule is
  schema-scoped privilege (own-schema write, SELECT elsewhere). `migrator`
  expresses migrations in that same vocabulary; `doadmin` sits entirely outside
  it.
- **doadmin stays the break-glass.** Keeping `doadmin` reserved for genuine
  cluster administration (rotating the per-service passwords, the one-time
  bootstrap, an emergency) means routine `db-changes` runs are not one fat-finger
  away from a cluster-level change. `doadmin` is still required for the bootstrap
  step below, because that is exactly the kind of role-creating, cross-schema
  operation it should own.

So: `migrator` is the off-repo admin key the `db-changes` skill consumes day to
day; `doadmin` is the superuser used only for provisioning and break-glass, and
it too lives off-repo (the `doctl databases connection` output, not a committed
file).

## The coder session never holds the admin key

A normal session carries `readonly` and only `readonly`. It never has the
`migrator` (or `doadmin`) credential in its environment. When an actual write or
migration is needed, the **`db-changes` skill** is the only path: it prompts for
the admin credential **interactively at runtime**, applies the change, and does
not persist the key anywhere — not to a `.env`, not to shell history, not to a
temp file that survives the run. The credential exists in memory for the length
of the operation and is gone after. If you find yourself wanting the admin key
in a `.env` to "make iteration faster," that is the smell the split exists to
catch — run it through `db-changes` instead.

## One-time bootstrap (chicken-and-egg)

Creating the `readonly` role is itself a privileged, cross-schema operation
(it `CREATE ROLE`s and `GRANT`s across schemas owned by the service roles), so
it needs the admin credential **once**. This is the only time the `readonly`
provisioning touches an admin key.

1. Make sure `db/bootstrap.sql` has already run, so the nine service roles and
   schemas exist (`ENVIRONMENT.md` → *Postgres (DO managed)*).
2. Pull the admin connection string from off-repo. For the genuine one-time
   provisioning, that is `doadmin` (it creates a role and alters default
   privileges owned by other roles):

   ```bash
   # doadmin URI from doctl — never commit this output
   ADMIN_URI=$(doctl databases connection 227f8ee1-0720-481a-a8ad-47255930bbdc --format URI --no-header)
   ```

3. Apply the role definition, passing the new read-only password as a psql
   variable (same shape as `db/bootstrap.sql`). There is no psql on the laptop;
   route through the Droplet's `postgres:16` container like the bootstrap does:

   ```bash
   ssh -i ~/.ssh/eloquent_do root@161.35.130.140 \
     "docker run --rm -i postgres:16 psql '$ADMIN_URI' \
        -v readonly_pw=\"'<pick-a-strong-password>'\" \
        < /dev/stdin" < db/prod-readonly-role.sql
   ```

   The file is idempotent: rerun it any time to reset the `readonly` password or
   pick up new schemas, and it is a no-op for everything already in place.
4. Store the resulting `readonly` conn string wherever prod-pointed `.env`s read
   it from. This one *is* allowed on disk — it is the read-only default.

Provisioning `migrator` (the day-to-day admin key) is the same shape — a small
idempotent SQL file granting write + DDL on the nine schemas with no superuser
bit, applied once as `doadmin` — and its credential then goes to the off-repo
location, not a `.env`. (That file is the natural companion to this split; add it
alongside `db/prod-readonly-role.sql` when `migrator` is cut over.)

## How this preserves write isolation

The existing invariant (decision `dev/decisions/0003-blanket-read-grants.md`)
is unchanged: each service role owns its own schema and may write only there;
every other service role gets `SELECT` only. Cross-schema writes still fail.

This split adds one more principal on top of that matrix — a read-only
*human/session* credential — without weakening it:

- `readonly` is a pure consumer. It owns nothing and is a member of nothing, so
  it cannot write to any schema, including via inherited service privileges. It
  is strictly weaker than any service role.
- The write side stays exactly where it was. Services still write their own
  schema over their own roles; the only credential that can write *across*
  schemas or change DDL is `migrator`, and it is reachable solely through
  `db-changes`, never from a session env.

Net: services keep own-schema write, everyone reads everywhere, and the
credential a human or a `.env` actually holds against prod is read-only by
default — with write power quarantined behind an interactive, off-disk key.
