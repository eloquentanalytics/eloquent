# /deploy

Deploy the current branch of `jobs` to production on the DigitalOcean Droplet and verify the new code is live.

## Prerequisites

- All changes committed to `main`
- Build passes (`npm run build`)
- Tests pass (`npm test`) — the pre-existing `extra_body` handler test failure is known and acceptable
- SSH access to the production Droplet

## Workflow

### 1. Pre-flight checks

```bash
npm run build && npm test
```

If there are uncommitted changes, commit them first (ask the user for a commit message if unclear).

### 2. Push to main

```bash
git push origin main
```

This pushes the new image source to GitHub. The Droplet does not auto-deploy — you must pull and restart manually.

### 3. Deploy on the Droplet

SSH to the Droplet, then:

```bash
cd /opt/eloquent
docker compose pull jobs
docker compose up -d jobs
```

Pull takes ~30–90s for a typical build, depending on layer reuse. Restart is near-instant.

### 4. Poll until the new code is live

Choose a verification strategy based on what changed:

- **If the change affects `/v1/models` response shape**: check for new/changed fields in the response.
- **If the change affects `/v1/chat/completions` behavior**: use a lightweight test request.
- **If the change is internal-only**: check the `/v1/models` endpoint returns 200 (confirms the service restarted and is healthy).

```bash
for i in $(seq 1 12); do
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "Authorization: Bearer eqk-REPLACE_WITH_PRODUCTION_KEY" \
    "https://jobs.eloquentanalytics.com/v1/models")
  echo "Attempt $i: HTTP $status"
  if [ "$status" = "200" ]; then
    echo "Production is live."
    break
  fi
  sleep 10
done
```

When you need to verify specific response content, pipe the curl output to `python3 -c` for JSON inspection (do not use `head -n -1` which is not portable on macOS).

### 5. Confirm and report

Once verified, report the result to the user:
- What was deployed (commit hash or summary)
- That production is confirmed live
- Any relevant verification output (e.g., new fields present, endpoint responding)

## Key details

- **Production URL**: `https://jobs.eloquentanalytics.com` (the legacy `https://complete.eloquentanalytics.com` stays aliased to the same container during the rename compat window)
- **Production API key**: `eqk-REPLACE_WITH_PRODUCTION_KEY`
- **Deploy trigger**: manual `docker compose pull && docker compose up -d` on the Droplet after `git push`
- **Typical pull+restart time**: 30–90 seconds
