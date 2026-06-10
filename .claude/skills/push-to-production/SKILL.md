---
description: Deploy the Eloquent monorepo to production. Use when the user says "deploy", "push to prod", "ship it", or "get this live".
disable-model-invocation: true
allowed-tools: Bash(rsync *) Bash(ssh *) Bash(npm *) Bash(npx *) Bash(curl *) Bash(node *) Bash(cd * && *) Bash(git status) Bash(git diff *) Bash(git log *)
---

# Push to Production

Deploy the Eloquent monorepo from the local checkout to the DigitalOcean
Droplet. The production environment is NOT a git tree — it receives files
via rsync. Docker Compose builds and runs all services from one image.

## Pre-flight

Before deploying, verify:

1. **SSH is reachable:**
   ```bash
   ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 hostname
   ```

2. **No uncommitted changes that shouldn't ship** (warn the user if dirty):
   ```bash
   git status --short
   ```

3. **Build surfaces first** (other services depend on its compiled output):
   ```bash
   cd /Users/philipodonnell/Projects/eloquent/lib/surfaces && npm run build
   ```

4. **Build each affected service** and run its tests:
   ```bash
   # For each service that changed:
   cd /Users/philipodonnell/Projects/eloquent/lib/<svc> && npx tsc --noEmit && npm run build && npm test
   ```

   Services and their test commands:
   - `lib/models` — `npm test` (vitest, 65 tests)
   - `lib/agents` — `npx tsc --noEmit` (no test suite yet)
   - `lib/account` — `npm test` (vitest)
   - `lib/complete` — `npm test` (vitest)
   - `lib/polls` — `npm test` (vitest)
   - `lib/tail` — `npm test` (vitest)
   - `lib/surfaces` — `npm test` (vitest)

## Deploy

### 1. Rsync

```bash
rsync -avz --delete \
  --exclude='.git/' --exclude='node_modules/' --exclude='dist/' \
  --exclude='.env*' --exclude='.auth/' \
  -e "ssh -i ~/.ssh/eloquent_do" \
  /Users/philipodonnell/Projects/eloquent/ root@161.35.130.140:/opt/eloquent/
```

### 2. Rebuild the Docker image

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "cd /opt/eloquent && docker compose build --no-cache"
```

This rebuilds all 7 service images (surfaces, polls, complete, account,
agents, models, tail) from one Dockerfile. Takes 2-5 minutes.

### 3. Restart containers

If **only source code changed** (no Caddyfile/compose/entrypoint changes):

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "cd /opt/eloquent && docker compose up -d --force-recreate <svc1> <svc2>"
```

If **Caddyfile changed** (rsync replaces inodes, so `caddy reload` won't
pick up changes — must force-recreate):

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "cd /opt/eloquent && docker compose up -d --force-recreate caddy"
```

If **docker-compose.yml or Dockerfile changed**, recreate everything:

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "cd /opt/eloquent && docker compose up -d --force-recreate"
```

### 4. Verify containers are running

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "docker ps --format '{{.Names}}\t{{.Status}}' | sort"
```

Check logs for any crash-looping containers:

```bash
ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "docker logs eloquent-<svc>-1 2>&1 | tail -10"
```

## Post-deploy smoke tests

Smoke scripts are bundled in `${CLAUDE_SKILL_DIR}/scripts/`. Run them
against production to verify health, auth, OAuth gates, and API
round-trips. Three services (complete, polls, account) have heavier
deps and must run from their service directories.

### Quick health check (all services)

Run this first to catch crash-looping containers:

```bash
for svc in surfaces complete polls account agents models tail; do
  echo -n "$svc: "
  curl -sf --max-time 5 "https://$svc.eloquentanalytics.com/health" 2>&1 \
    | node -e "process.stdin.on('data',d=>{try{const j=JSON.parse(d);console.log(j.status,j.db||'')}catch{console.log(d.toString().trim())}})" \
    || echo "UNREACHABLE"
done
```

### Surfaces (public, no auth needed)

```bash
node ${CLAUDE_SKILL_DIR}/scripts/smoke-surfaces.mjs
```

Checks: agent console at `/`, human shell at `/app/`, `/api/surfaces`
catalog, `/api/openapi`, `/robots.txt`, `/.well-known/mcp.json`,
`POST /api/tools/list_surfaces`, `/llms.txt`.

### Models

```bash
MODELS_API_KEY=$(ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "grep ELOQUENT_API_KEY__MODELS /opt/eloquent/.env | cut -d= -f2") \
  node ${CLAUDE_SKILL_DIR}/scripts/smoke-models.mjs
```

Checks: `/health`, discovery endpoints (`/robots.txt`, `/llms.txt`,
`/.well-known/agent.json`), OAuth gates on `/` and `/app/`, API auth
enforcement, models catalog, presets, workers.

### Agents

```bash
AGENTS_API_KEY=$(ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "grep ELOQUENT_API_KEY__AGENTS /opt/eloquent/.env | cut -d= -f2") \
  node ${CLAUDE_SKILL_DIR}/scripts/smoke-agents.mjs
```

Checks: `/health`, discovery endpoints, OAuth gates, API auth
enforcement, agent definitions list.

### Tail (requires Node 22+ for WebSocket global)

```bash
ELOQUENT_API_KEY__TAIL=$(ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "grep ELOQUENT_API_KEY__TAIL /opt/eloquent/.env | cut -d= -f2") \
  node ${CLAUDE_SKILL_DIR}/scripts/smoke-tail.mjs
```

Checks: `/health` with `journal:"following"`, WebSocket upgrade +
connection, real-time log frame delivery (sends marker requests, waits
for them to appear on the stream).

### Complete (run from service dir — imports worker-sdk)

```bash
ELOQUENT_API_KEY=$(ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "grep ELOQUENT_API_KEY__COMPLETE /opt/eloquent/.env | cut -d= -f2") \
MASTER_CALLER_SPECIALIST_ID=$(ssh -i ~/.ssh/eloquent_do -o BatchMode=yes root@161.35.130.140 \
  "grep MASTER_CALLER_SPECIALIST_ID /opt/eloquent/.env | cut -d= -f2") \
  node lib/complete/scripts/smoke-job-board.mjs
```

Checks: `/health`, full async job lifecycle (submit, worker fetch,
result delivery, result retrieval). Must run from repo root because it
imports `../dist/src/worker-sdk.js`.

### Polls (run from service dir — requires tsx + Chrome)

```bash
cd lib/polls && npx tsx scripts/production-smoke.ts
```

Pass `HEADED=1` to watch the browser. First run opens a headed Chrome
window for Google OAuth. Subsequent runs replay the session headlessly.
Checks: full poll lifecycle (create question, generate options, submit,
watch results until completion).

### Account (run from service dir — requires Playwright)

```bash
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:smoke --prefix lib/account
```

If the storage state has expired (bounces to Auth0), re-run setup first:

```bash
ACCOUNT_BASE_URL=https://account.eloquentanalytics.com \
  npm run oauth:setup --prefix lib/account
```

Checks: `/app/` dashboard renders, `/api/auth/me` returns session,
`/api/specialists/<id>` works with cookie-only auth, `/` agent shell
serves.

### Environment audit

Verify all env vars referenced in `docker-compose.yml` are present and
non-empty in the Droplet's `.env`:

```bash
bash ${CLAUDE_SKILL_DIR}/scripts/audit-prod-env.sh
```

## Rollback

There is no automated rollback. To revert:

1. Check out the previous commit locally
2. Re-run the rsync + rebuild + restart sequence
3. The `.env` on the Droplet is never overwritten by rsync (excluded),
   so credential changes must be reverted manually

## Service inventory

| Service | Subdomain | Container | Port |
|---------|-----------|-----------|------|
| surfaces | surfaces.eloquentanalytics.com | eloquent-surfaces-1 | 3000 |
| complete | complete.eloquentanalytics.com | eloquent-complete-1 | 3000 |
| polls | polls.eloquentanalytics.com | eloquent-polls-1 | 3000 |
| account | account.eloquentanalytics.com | eloquent-account-1 | 3000 |
| agents | agents.eloquentanalytics.com | eloquent-agents-1 | 3000 |
| models | models.eloquentanalytics.com | eloquent-models-1 | 3000 |
| tail | tail.eloquentanalytics.com | eloquent-tail-1 | 3000 |
| caddy | *.eloquentanalytics.com | eloquent-caddy-1 | 80, 443 |
| redis | (internal) | eloquent-redis-1 | 6379 |
