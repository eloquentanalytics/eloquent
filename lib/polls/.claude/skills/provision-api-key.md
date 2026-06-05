# Skill: Provision API Key

Create a named, pre-funded Eloquent Poll API key for agents or studies. Register it locally so you can refer to it by name later (e.g. "the eloquent registry key").

## When to use

- Spinning up a new agent or study account with starting credit
- First-time setup before running `create-poll`, `create-poll-studies`, or `registry-model-analysis`
- Issuing a key that should be remembered by a friendly name

## Prerequisites

Load admin credentials from `.env.local`:

```bash
set -a && source .env.local && set +a
BASE="${EP_BASE_URL:-https://polls.eloquentanalytics.com}"
```

Required env vars:

| Var | Purpose |
|-----|---------|
| `ADMIN_SECRET` | Bearer token for internal admin routes |
| `EP_BASE_URL` | Optional override; defaults to production |

## Key registry

Named keys live in **`dev/api-keys-registry.json`** (gitignored). Copy the example if missing:

```bash
cp dev/api-keys-registry.example.json dev/api-keys-registry.json
```

Each entry tracks:

- `name` — slug (e.g. `eloquent-registry`)
- `display_name` — human label (e.g. "The Eloquent Registry Key")
- `aliases` — extra phrases you might use in chat
- `label` — provision label (maps to `provisioned\|{label}` user)
- `user_id` — filled in after first provision
- `env_var` — where the plaintext key is stored in `.env.local`
- `email` — synthetic user email for Stripe

**When the user mentions a key by name**, read `dev/api-keys-registry.json` and match against `name`, `display_name`, or `aliases`. Load the secret from `.env.local` via `env_var`. Never commit plaintext keys.

## Step 1: Provision

Pick a slug `label` (lowercase, hyphens) and starting credit in cents ($100 = `10000`).

```bash
curl -s -X POST "$BASE/api/internal/provision" \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "label": "eloquent-registry",
    "email": "registry@eloquentanalytics.com",
    "credit_cents": 10000
  }'
```

Response fields:

| Field | Meaning |
|-------|---------|
| `user_id` | Stable user UUID — save to registry |
| `api_key` | Plaintext key — shown once |
| `is_new_user` | `true` on first provision for this label |
| `credit_granted_cents` | Stripe credit granted |

**Note:** Re-running provision for the same `label` reuses the user but mints a **new** API key. Use the top-up skill to add credit without rotating keys.

## Step 2: Save the key

Append to `.env.local` (use the `env_var` from your registry entry):

```bash
EP_REGISTRY_API_KEY="ep_k_..."
```

## Step 3: Update the registry

Edit `dev/api-keys-registry.json` — set `user_id`, `created_at` (ISO date), and confirm `label` / `env_var` match.

Example entry after provision:

```json
{
  "name": "eloquent-registry",
  "display_name": "The Eloquent Registry Key",
  "aliases": ["registry key", "registry analysis key"],
  "description": "Runs registry model analysis and preset experiments.",
  "label": "eloquent-registry",
  "user_id": "uuid-from-provision-response",
  "email": "registry@eloquentanalytics.com",
  "env_var": "EP_REGISTRY_API_KEY",
  "created_at": "2026-05-29",
  "last_topup_at": "2026-05-29",
  "last_topup_cents": 10000,
  "notes": ""
}
```

## Step 4: Verify

```bash
API_KEY="${EP_REGISTRY_API_KEY}"
curl -s "$BASE/api/balance" -H "Authorization: Bearer $API_KEY"
```

## Credit amounts

| Dollars | `credit_cents` |
|---------|----------------|
| $1 | 100 |
| $10 | 1000 |
| $100 | 10000 |

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| 401 Unauthorized | Bad or missing `ADMIN_SECRET` | Check `.env.local` and `/opt/eloquent/.env` on the Droplet |
| 400 label/email required | Missing body fields | Include both |
| Key works but 402 later | Balance spent | Use **topup-api-key** skill |

## Related skills

- **topup-api-key** — add credit to an existing named key
- **create-poll** / **create-poll-studies** / **registry-model-analysis** — consume a provisioned key
