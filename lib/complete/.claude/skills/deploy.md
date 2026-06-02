# /deploy

Deploy the current branch to production on Render and verify the new code is live.

## Prerequisites

- All changes committed to `main`
- Build passes (`npm run build`)
- Tests pass (`npm test`) — the pre-existing `extra_body` handler test failure is known and acceptable

## Workflow

### 1. Pre-flight checks

Run build and tests to confirm the code is deployable:

```bash
npm run build && npm test
```

If there are uncommitted changes, commit them first (ask the user for a commit message if unclear).

### 2. Push to main

```bash
git push origin main
```

Render deploys automatically on push to `main`.

### 3. Wait for Render to build

Render builds typically take 5-7 minutes. Sleep for 5 minutes before starting to poll. Do not poll earlier — the old code will still be serving and you will waste attempts.

```bash
sleep 300
```

### 4. Poll until the new code is live

You need a way to distinguish the new deploy from the old one. Choose a verification strategy based on what changed:

- **If the change affects `/v1/models` response shape**: check for new/changed fields in the response.
- **If the change affects `/v1/chat/completions` behavior**: use a lightweight test request.
- **If the change is internal-only**: check the `/v1/models` endpoint returns 200 (confirms the service restarted and is healthy).

Poll with retries and 15-second intervals. Use up to 20 attempts (5 more minutes after the initial wait).

```bash
# Example: verify /v1/models is healthy
for i in $(seq 1 20); do
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "Authorization: Bearer eqk-REPLACE_WITH_PRODUCTION_KEY" \
    "https://eloquentcomplete.onrender.com/v1/models")
  echo "Attempt $i: HTTP $status"
  if [ "$status" = "200" ]; then
    echo "Production is live."
    break
  fi
  sleep 15
done
```

When you need to verify specific response content, pipe the curl output to `python3 -c` for JSON inspection (do not use `head -n -1` which is not portable on macOS).

### 5. Confirm and report

Once verified, report the result to the user:
- What was deployed (commit hash or summary)
- That production is confirmed live
- Any relevant verification output (e.g. new fields present, endpoint responding)

## Key details

- **Production URL**: `https://eloquentcomplete.onrender.com`
- **Production API key**: `eqk-REPLACE_WITH_PRODUCTION_KEY`
- **Deploy trigger**: push to `main` branch
- **Typical deploy time**: 5-7 minutes from push
