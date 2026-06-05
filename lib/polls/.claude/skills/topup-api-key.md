# Skill: Top Up API Key

Add Stripe credit to an existing provisioned user without minting a new API key. Look up the target by friendly name from the local key registry.

## When to use

- A named key returns 402 Insufficient balance
- Refunding a study or agent account mid-run
- The user says "top up the eloquent registry key" or similar

## Prerequisites

```bash
set -a && source .env.local && set +a
BASE="${EP_BASE_URL:-https://polls.eloquentanalytics.com}"
REGISTRY="dev/api-keys-registry.json"
```

Requires `ADMIN_SECRET` in `.env.local`.

## Resolve a key by name

Read **`dev/api-keys-registry.json`**. Match the user's phrase against:

1. `name` (slug)
2. `display_name`
3. Any string in `aliases`

Example: "the eloquent registry key" → entry with `name: "eloquent-registry"`.

Use `user_id` if set; otherwise fall back to `label`.

## Step 1: Top up

By **user_id** (preferred when registry is populated):

```bash
curl -s -X POST "$BASE/api/internal/topup" \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "user_id": "USER_ID_FROM_REGISTRY",
    "credit_cents": 5000
  }'
```

By **label** (works even if `user_id` is blank):

```bash
curl -s -X POST "$BASE/api/internal/topup" \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "label": "eloquent-registry",
    "credit_cents": 5000
  }'
```

Response:

| Field | Meaning |
|-------|---------|
| `user_id` | User credited |
| `label` | Present when topped up by label |
| `credit_granted_cents` | Amount added |

## Step 2: Update registry metadata

After a successful top-up, edit `dev/api-keys-registry.json`:

- Set `last_topup_at` to today's ISO date
- Set `last_topup_cents` to the amount granted
- Backfill `user_id` from the response if it was empty

## Step 3: Verify balance

Load the key from `.env.local` using the entry's `env_var`:

```bash
API_KEY="${EP_REGISTRY_API_KEY}"   # swap env_var as needed
curl -s "$BASE/api/balance" -H "Authorization: Bearer $API_KEY"
```

## Credit amounts

| Dollars | `credit_cents` |
|---------|----------------|
| $1 | 100 |
| $10 | 1000 |
| $50 | 5000 |
| $100 | 10000 |

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| 401 Unauthorized | Bad `ADMIN_SECRET` | Check `.env.local` / `/opt/eloquent/.env` on the Droplet |
| 404 User not found | Wrong `user_id` or never provisioned | Run **provision-api-key** first |
| 400 credit_cents must be positive | Zero or negative amount | Use a positive integer |
| Balance unchanged after 200 | Stripe lag | Wait a few seconds and re-check `/api/balance` |

## Related skills

- **provision-api-key** — create a new named key (first time)
- **create-poll** — mentions provision endpoint in 402 troubleshooting
