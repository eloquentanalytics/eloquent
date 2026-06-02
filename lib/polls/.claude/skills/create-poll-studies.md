# Skill: Create Polls for Studies

Run Eloquent Poll studies against production. Create polls, set visibility, add models to existing polls, and generate shareable result URLs.

## Credentials

```bash
API_KEY="ep_k_gvhamAo8jVr6C0AMDkB14WV-ni3SX4QH"
BASE="https://polls.eloquentanalytics.com"
```

This key has $100 credit. All commands below use these variables.

## 1. Create a poll

```bash
curl -s -X POST "$BASE/api/poll" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "Which programming language will matter most in 2030?",
    "options": ["Python", "TypeScript", "Rust", "Go"],
    "preset": "broad",
    "visibility": "public",
    "max_cost_usd": 1.00,
    "surface": "study"
  }'
```

### Parameters

| Parameter | Required | Default | Description |
|-----------|----------|---------|-------------|
| `question` | yes | - | The question to poll models on (min 10 chars) |
| `options` | yes | - | 2-10 discrete choices for models to vote on |
| `preset` | no | `broad` | Model roster (see Presets below) |
| `visibility` | no | `private` | Set to `"public"` to make the result page shareable |
| `poll_type` | no | `fptp` | Voting method (only FPTP currently) |
| `confidence_threshold` | no | `0.95` | Early termination threshold (0-1) |
| `max_cost_usd` | no | `1.00` | Budget cap for this poll |
| `surface` | no | `canonical_api_surface` | Attribution tag (use `"study"` for research) |

### Visibility

- `"private"` (default) -- only accessible via direct URL, not listed in recent feeds
- `"public"` -- listed in public feeds, shareable result page

Visibility is set at creation time and cannot be changed after the poll runs.

### Presets

| Preset | Models | Use case |
|--------|--------|----------|
| `broad` | ~15 | Default. Diverse providers: Anthropic, OpenAI, Google, Meta, Mistral, Cohere, Amazon, Qwen |
| `fast` | ~10 | Cheaper, lower-latency models for quick iterations |
| `strong` | ~10 | Frontier-quality models only (includes Claude Opus, o3-mini, GPT-4.1, Gemini Pro) |

### Shorthand format

For quick polls:

```bash
curl -s -X POST "$BASE/api/poll" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"poll": "Best color? [Red, Blue, Green, Purple]", "visibility": "public"}'
```

## 2. Read the response

The poll executes synchronously. The response arrives when all models have voted or early termination triggers.

Key response fields:
- `poll_id` -- e.g. `EP-2026-04-28-W5e_Yd`
- `status` -- `success`, `partial`, or `failed`
- `winning_option` -- the winner (null if tie)
- `is_tie` -- boolean
- `tally` -- `{"Python": 7, "Rust": 2, "TypeScript": 0, "Go": 0}`
- `votes` -- per-model detail: `model_id`, `chosen_option`, `latency_ms`, `estimated_cost`, `error`
- `early_terminated` / `termination_reason` -- `mathematical_lock`, `confidence`, `budget`, `roster_exhausted`
- `timing.total_ms` -- total runtime in milliseconds

## 3. Get the shareable result URL

If the poll was created with `"visibility": "public"`, the result page is:

```
https://polls.eloquentanalytics.com/result/{poll_id}
```

The result detail API (no auth required):

```bash
curl -s "$BASE/api/results/EP-2026-04-28-W5e_Yd"
```

## 4. List available models

### Full model registry

To get every model available for individual selection via `model_ids`:

```bash
curl -s "$BASE/api/registry" | python3 -m json.tool
```

No authentication required. Returns all models from the proxy registry (~86 chat models). Each entry has:

| Field | Description |
|-------|-------------|
| `id` | Full model ID in `route::publisher::provider::snapshot` format. **This is the value to pass in `model_ids`.** |
| `publisher` | Provider name (e.g. `anthropic`, `openai`, `google`) |
| `alias` | Human-readable name (e.g. `claude-sonnet-4`) |
| `tags` | Space-separated capability tags, or `null` |
| `max_input_tokens` | Maximum input context length |
| `max_output_tokens` | Maximum output length |
| `input_cost_per_token` | Cost per input token |
| `output_cost_per_token` | Cost per output token |

### Extract just the IDs

```bash
# All model IDs
curl -s "$BASE/api/registry" | python3 -c "
import json, sys
for m in json.load(sys.stdin)['models']:
    print(m['id'])
"
```

```bash
# Filter by publisher
curl -s "$BASE/api/registry" | python3 -c "
import json, sys
for m in json.load(sys.stdin)['models']:
    if m['publisher'] == 'anthropic':
        print(m['id'])
"
```

```bash
# Filter by tag
curl -s "$BASE/api/registry" | python3 -c "
import json, sys
for m in json.load(sys.stdin)['models']:
    if m['tags'] and 'frontier_quality' in m['tags']:
        print(m['id'])
"
```

### Presets (curated subsets)

Presets are curated groups of models. Use `/api/presets` to see which models belong to each preset:

```bash
curl -s "$BASE/api/presets" | python3 -m json.tool
```

This returns ~20 models across three presets (`broad`, `fast`, `strong`). Preset models that are also in the full registry include a `registryId` field.

**When creating a poll, you choose a preset. When continuing a poll, you can add any model from `/api/registry` by its `id`.**

## 5. Add models to an existing poll

After a poll completes, you can add more models to it. Already-voted models are automatically excluded.

### Option A: Add by preset

```bash
curl -s -X POST "$BASE/api/poll/EP-2026-04-28-W5e_Yd/continue" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"preset": "strong"}'
```

### Option B: Add specific models by ID

Use any `id` from `/api/registry`:

```bash
curl -s -X POST "$BASE/api/poll/EP-2026-04-28-W5e_Yd/continue" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model_ids": [
      "direct_anthropic::anthropic::anthropic::claude-opus-4-1-20250805",
      "direct_openai::openai::openai::o3-mini-2025-01-31"
    ]
  }'
```

### Option C: Let the system choose based on a hint

```bash
curl -s -X POST "$BASE/api/poll/EP-2026-04-28-W5e_Yd/continue" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model_selection_hint": "add frontier reasoning models"}'
```

The continue endpoint returns the merged result with updated tally and votes.

## 6. Study workflow example

Run a study: create a poll, wait for results, add more models, get the public URL.

```bash
# Set credentials
API_KEY="ep_k_gvhamAo8jVr6C0AMDkB14WV-ni3SX4QH"
BASE="https://polls.eloquentanalytics.com"

# Create a public poll with the broad preset
RESULT=$(curl -s -X POST "$BASE/api/poll" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "Should AI systems be required to disclose when they are AI?",
    "options": ["Yes, always", "Only in high-stakes contexts", "No, disclosure should be optional", "No opinion"],
    "preset": "broad",
    "visibility": "public",
    "max_cost_usd": 1.00,
    "surface": "study"
  }')

echo "$RESULT" | python3 -m json.tool

# Extract poll ID
POLL_ID=$(echo "$RESULT" | python3 -c "import json,sys; print(json.load(sys.stdin)['poll_id'])")

# Add the strong preset models that weren't in broad
curl -s -X POST "$BASE/api/poll/$POLL_ID/continue" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"preset": "strong"}' | python3 -m json.tool

# Public result page
echo "Result URL: $BASE/result/$POLL_ID"

# Download votes as JSON
curl -s "$BASE/api/results/$POLL_ID" > "${POLL_ID}.json"
```

## Troubleshooting

| Error | Status | Cause |
|-------|--------|-------|
| Unauthorized | 401 | Bad API key |
| Insufficient balance | 402 | Out of credit |
| You do not own this poll | 403 | Trying to continue someone else's poll |
| Poll not found | 404 | Wrong poll_id |
| All specified models have already voted | 409 | All requested models already in the poll |
| Poll execution failed | 500 | Check question/options validity |

## Reference

- Result page: `https://polls.eloquentanalytics.com/result/{poll_id}`
- API docs (Swagger): `https://polls.eloquentanalytics.com/api/docs`
- OpenAPI spec: `https://polls.eloquentanalytics.com/api/openapi.json`
