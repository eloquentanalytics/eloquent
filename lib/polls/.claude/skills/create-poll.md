# Skill: Create Poll via API

## Prerequisites
- API key: stored in `.env.local` as the provisioned user's key
- Production URL: `https://polls.eloquentanalytics.com`

Load the API key:
```bash
API_KEY="ep_k_hxVgl96siq4TvKOV6RMATNX1P-Lu74td"
BASE="https://polls.eloquentanalytics.com"
```

## Step 1: Create the poll

```bash
curl -s -X POST "$BASE/api/poll" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "YOUR QUESTION HERE",
    "options": ["Option A", "Option B", "Option C"],
    "preset": "fast",
    "max_cost_usd": 1.00,
    "surface": "cli_test"
  }'
```

### Presets
| Preset   | Models | Description |
|----------|--------|-------------|
| `fast`   | ~10    | Cheap, low-latency efficient models |
| `broad`  | ~15    | Architecture-diverse generalist models |
| `strong` | ~10    | Frontier-quality models |

### Shorthand format
```bash
curl -s -X POST "$BASE/api/poll" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"poll": "What is the best color? [Red, Blue, Green, Purple]"}'
```

## Step 2: Read the response

The poll executes synchronously. The response includes:
- `poll_id` — e.g. `EP-2026-04-28-djLqPW`
- `status` — `success`, `partial`, or `failed`
- `winning_option` — the winner (null if tie)
- `tally` — vote counts per option
- `votes` — per-model vote details (model_id, chosen_option, latency_ms, estimated_cost)
- `early_terminated` / `termination_reason` — whether the poll stopped early (mathematical_lock, confidence, budget, roster_exhausted)

No polling loop needed — the response arrives when all models have voted or early termination triggers. Typical wait: 5-30 seconds for `fast`, up to 60s for `broad`/`strong`.

## Step 3: Continue a poll (add more models)

To add new specialists to a completed poll:

```bash
curl -s -X POST "$BASE/api/poll/$POLL_ID/continue" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "preset": "strong"
  }'
```

Options for model selection (pick one):
- `"model_ids": ["direct_openai::openai::openai::gpt-4.1-2025-04-14", ...]` — explicit models
- `"preset": "broad"` — preset-based selection
- `"model_selection_hint": "add frontier reasoning models"` — LLM-based selection

Already-voted models are automatically excluded.

## Step 4: View results

```bash
curl -s "$BASE/api/results/$POLL_ID"
```

This is a public/shareable endpoint (no auth required). Returns the full poll result including question, options, tally, and all votes.

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| 401 Unauthorized | Bad API key | Check key in `.env.local` |
| 402 Insufficient balance | No credit | Use **topup-api-key** skill (or **provision-api-key** for new keys) |
| 500 Poll execution failed | Check container logs on the Droplet | `ssh root@<droplet> 'docker logs --tail 200 eloquent-polls'` |
| All models timeout | Proxy queue stalled | Check EloquentProxy health |
| `tools[0].function.name` missing | Tool format bug (fixed in 1.0.28) | Ensure version >= 1.0.28 |
