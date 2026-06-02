# Skill: Diagnose Model Errors

Query, aggregate, and triage model failures across Eloquent Poll runs. Use this when investigating why specific models fail, identifying patterns in errors, or deciding whether to remove a model from the roster.

## Prerequisites

### Database connection

**Use the production DATABASE_URL from `.env.production`**, not `.env.local`. The local env file points to a different Neon branch and will not contain production poll data.

```bash
source .env.production && echo "$DATABASE_URL"
```

### API access

```bash
API_KEY="ep_k_ZimD3cFZ1Xx0I6yiRpBHiYvCzSNJPpxK"
BASE="https://polls.eloquentanalytics.com"
```

## 1. Query errors for a single poll via API

```bash
POLL_ID="EP-xxxxxxxx"

curl -s "$BASE/api/results/$POLL_ID" \
  -H "Authorization: Bearer $API_KEY" \
  | python3 -c "
import json, sys
data = json.load(sys.stdin)
failed = [v for v in data.get('votes', []) if not v.get('success')]
print(f'Failed: {len(failed)} / {len(data.get(\"votes\", []))}')
for v in failed:
    print(f'  {v[\"model_id\"]}')
    print(f'    error: {v.get(\"error\", \"(none)\")}')
    print(f'    latency: {v.get(\"latency_ms\", \"-\")}ms')
"
```

## 2. Cross-poll SQL queries

All queries use the Neon database. Source `DATABASE_URL` from `.env.production` first.

**Important:** Some seed rows store `votes` as a string instead of a JSONB array. Always include the `jsonb_typeof(r.votes) = 'array'` guard to avoid `cannot extract elements from a scalar` errors.

Since `psql` may not be installed locally, use `node` with `pg`:

```bash
source .env.production
node --env-file=.env.production -e '
const pg = require("pg");
const client = new pg.Client(process.env.DATABASE_URL);
client.connect().then(async () => {
  const res = await client.query(`YOUR SQL HERE`);
  console.table(res.rows);
  await client.end();
}).catch(e => { console.error(e.message); process.exit(1); });
'
```

### Recent errors (last 7 days)

```sql
SELECT
  v->>'model_id' AS model,
  v->>'error'    AS error,
  r.result_id    AS poll_id,
  r.created_at
FROM ep_results r,
     jsonb_array_elements(r.votes) AS v
WHERE jsonb_typeof(r.votes) = 'array'
  AND (v->>'success')::boolean = false
  AND r.created_at > NOW() - INTERVAL '7 days'
ORDER BY r.created_at DESC
LIMIT 100;
```

### Error frequency by model

```sql
SELECT
  v->>'model_id' AS model,
  COUNT(*)       AS error_count
FROM ep_results r,
     jsonb_array_elements(r.votes) AS v
WHERE jsonb_typeof(r.votes) = 'array'
  AND (v->>'success')::boolean = false
  AND r.created_at > NOW() - INTERVAL '7 days'
GROUP BY v->>'model_id'
ORDER BY error_count DESC;
```

### Error frequency by error message

```sql
SELECT
  LEFT(v->>'error', 120) AS error_message,
  COUNT(*)               AS occurrences,
  COUNT(DISTINCT v->>'model_id') AS affected_models
FROM ep_results r,
     jsonb_array_elements(r.votes) AS v
WHERE jsonb_typeof(r.votes) = 'array'
  AND (v->>'success')::boolean = false
  AND r.created_at > NOW() - INTERVAL '7 days'
GROUP BY LEFT(v->>'error', 120)
ORDER BY occurrences DESC;
```

### Model failure rates (success vs failure)

```sql
SELECT
  v->>'model_id' AS model,
  COUNT(*) FILTER (WHERE (v->>'success')::boolean = true)  AS successes,
  COUNT(*) FILTER (WHERE (v->>'success')::boolean = false) AS failures,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE (v->>'success')::boolean = false) / COUNT(*),
    1
  ) AS failure_pct
FROM ep_results r,
     jsonb_array_elements(r.votes) AS v
WHERE jsonb_typeof(r.votes) = 'array'
  AND r.created_at > NOW() - INTERVAL '7 days'
GROUP BY v->>'model_id'
HAVING COUNT(*) FILTER (WHERE (v->>'success')::boolean = false) > 0
ORDER BY failure_pct DESC;
```

### Errors for a specific model

```sql
SELECT
  v->>'error'  AS error,
  r.result_id  AS poll_id,
  r.created_at
FROM ep_results r,
     jsonb_array_elements(r.votes) AS v
WHERE jsonb_typeof(r.votes) = 'array'
  AND (v->>'success')::boolean = false
  AND v->>'model_id' = 'direct_openai::openai::openai::gpt-4o'   -- replace with target model
  AND r.created_at > NOW() - INTERVAL '30 days'
ORDER BY r.created_at DESC;
```

## 3. Common error categories

| Error pattern | Meaning | Typical cause |
|---------------|---------|---------------|
| `NoToolCallError` | Model did not call the vote tool | Safety refusal, ambiguous question, or model doesn't follow tool-use instructions well |
| `timeout` / `ETIMEDOUT` / `ECONNRESET` | Network or provider timeout | Provider infrastructure issues; transient |
| `429` / `rate_limit` / `Too Many Requests` | Rate limiting | Provider throttling; back off or reduce concurrency |
| `invalid_request_error` | Bad request to provider API | Incompatible model parameters, unsupported feature, or model deprecated |
| `content_filter` / `content_policy` | Content filter triggered | Provider safety filter rejected the question |
| `insufficient_quota` / `billing` | Provider billing issue | Out of credits on that provider account |
| `model_not_found` / `404` | Model ID invalid or retired | Model was removed from provider; update registry |

## 4. Triage decision tree

```
Is the error affecting ONE model or MANY?
  |
  +-- ONE model (model-specific)
  |     |
  |     +-- NoToolCallError on every poll?
  |     |     -> Model can't do tool use reliably. Remove from roster or flag as "unreliable".
  |     |
  |     +-- 429 / rate limit?
  |     |     -> Reduce concurrency for that provider. Temporary.
  |     |
  |     +-- model_not_found / 404?
  |     |     -> Model deprecated. Remove from registry.
  |     |
  |     +-- Intermittent timeouts?
  |           -> Provider infra issue. Keep in roster, monitor.
  |
  +-- MANY models (question-specific or systemic)
        |
        +-- All same error (e.g. content_filter)?
        |     -> Question triggers safety filters. Rephrase the question.
        |
        +-- NoToolCallError across providers?
        |     -> Question is too ambiguous or models can't map it to the options. Simplify.
        |
        +-- All timeouts?
              -> Infrastructure issue (our side or upstream). Check server logs.
```

## 5. Running queries via psql

```bash
# One-liner (pipe SQL directly)
psql "$DATABASE_URL" -c "SELECT v->>'model_id', v->>'error' FROM ep_results r, jsonb_array_elements(r.votes) AS v WHERE (v->>'success')::boolean = false AND r.created_at > NOW() - INTERVAL '1 day' LIMIT 20;"

# From a file
psql "$DATABASE_URL" -f errors.sql

# With nice formatting
psql "$DATABASE_URL" --pset=format=wrapped -c "..."
```

## Reference

- VoteResult schema: `src/lib/dial/evaluate.ts:22-30`
- DB schema: `src/db/schema.ts:68-96` (`ep_results` table, `votes` is JSONB array of VoteResult)
- Result API: `GET /api/results/{poll_id}` returns full poll data including `votes[]`
- Audit modal: `src/static/js/result.js` `openAuditModal()` — shows error details per model
