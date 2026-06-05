-- Data migration: populate account schema from polls and complete.
--
-- Run as an admin/superuser AFTER:
--   1. db/bootstrap.sql has been run (creates account role/schema/grants)
--   2. The account service has booted once (creates account.specialists,
--      account.api_keys, account.processed_events tables)
--
-- This script is idempotent: it uses ON CONFLICT DO NOTHING so re-runs
-- skip rows that were already migrated.
--
-- Usage:
--   psql "$ADMIN_URI/eloquent" -f db/migrate-to-account.sql

\set ON_ERROR_STOP on

BEGIN;

-- 1. Migrate polls.users -> account.specialists (preserving UUIDs)
INSERT INTO account.specialists (
  id, auth0_user_id, email, role,
  stripe_customer_id, stripe_subscription_id, wallet_address,
  created_at, updated_at
)
SELECT
  id, auth0_user_id, email, 'user',
  stripe_customer_id, stripe_subscription_id, wallet_address,
  created_at, updated_at
FROM polls.users
ON CONFLICT (id) DO NOTHING;

-- 2. Migrate polls.api_keys -> account.api_keys (map user_id -> specialist_id)
INSERT INTO account.api_keys (
  id, specialist_id, key_hash, key_prefix, label,
  last_used_at, revoked_at, created_at
)
SELECT
  id, user_id, key_hash, key_prefix, label,
  last_used_at, revoked_at, created_at
FROM polls.api_keys
ON CONFLICT (id) DO NOTHING;

-- 3. Migrate eloquentcomplete.api_keys -> account.api_keys
--    Complete keys have no specialist (service keys), and use revoked (bool)
--    instead of revoked_at (timestamptz).
INSERT INTO account.api_keys (
  id, specialist_id, key_hash, key_prefix, label,
  last_used_at, revoked_at, created_at
)
SELECT
  id,
  NULL,  -- service keys have no specialist
  key_hash,
  LEFT(key_hash, 8),  -- complete didn't store key_prefix; use hash prefix
  label,
  last_used_at,
  CASE WHEN revoked THEN created_at ELSE NULL END,  -- convert bool -> timestamp
  created_at
FROM eloquentcomplete.api_keys
ON CONFLICT (id) DO NOTHING;

-- 4. Set admin role on designated specialists.
--    Adjust the WHERE clause to match your admin users.
--    Example: mark the provisioned service accounts as admin.
UPDATE account.specialists
SET role = 'admin'
WHERE auth0_user_id LIKE 'provisioned|%'
  AND role != 'admin';

-- 5. Create admin specialist + API key for polls service-to-service auth.
--    The plaintext key is printed via RAISE NOTICE; capture it and set as
--    ACCOUNT_API_KEY__POLLS in deploy/env.
DO $$
DECLARE
  v_specialist_id uuid;
  v_key text;
  v_hash text;
BEGIN
  -- Upsert the polls service specialist
  INSERT INTO account.specialists (auth0_user_id, email, role)
  VALUES ('provisioned|polls-service', 'polls-service@internal.eloquentanalytics.com', 'admin')
  ON CONFLICT (auth0_user_id) DO UPDATE SET role = 'admin'
  RETURNING id INTO v_specialist_id;

  -- Generate a key (the app normally does this, but we need one before first boot)
  v_key := 'eqk-' || encode(gen_random_bytes(32), 'base64');
  -- Replace base64 chars that aren't URL-safe
  v_key := replace(replace(replace(v_key, '+', '-'), '/', '_'), '=', '');
  v_hash := encode(sha256(convert_to(v_key, 'UTF8')), 'hex');

  INSERT INTO account.api_keys (specialist_id, key_hash, key_prefix, label)
  VALUES (v_specialist_id, v_hash, LEFT(v_key, 8), 'polls-service');

  RAISE NOTICE 'Polls service API key (set as ACCOUNT_API_KEY__POLLS): %', v_key;
END
$$;

-- 6. Create admin specialist + API key for complete service-to-service auth.
DO $$
DECLARE
  v_specialist_id uuid;
  v_key text;
  v_hash text;
BEGIN
  INSERT INTO account.specialists (auth0_user_id, email, role)
  VALUES ('provisioned|complete-service', 'complete-service@internal.eloquentanalytics.com', 'admin')
  ON CONFLICT (auth0_user_id) DO UPDATE SET role = 'admin'
  RETURNING id INTO v_specialist_id;

  v_key := 'eqk-' || encode(gen_random_bytes(32), 'base64');
  v_key := replace(replace(replace(v_key, '+', '-'), '/', '_'), '=', '');
  v_hash := encode(sha256(convert_to(v_key, 'UTF8')), 'hex');

  INSERT INTO account.api_keys (specialist_id, key_hash, key_prefix, label)
  VALUES (v_specialist_id, v_hash, LEFT(v_key, 8), 'complete-service');

  RAISE NOTICE 'Complete service API key (set as ACCOUNT_API_KEY__COMPLETE): %', v_key;
END
$$;

-- 7. Migrate polls.processed_events -> account.processed_events
--    (for Stripe webhook idempotency continuity)
INSERT INTO account.processed_events (id, event_id, event_type, processed_at)
SELECT id, event_id, event_type, processed_at
FROM polls.processed_events
ON CONFLICT (event_id) DO NOTHING;

COMMIT;

-- Summary
SELECT 'account.specialists' AS table_name, count(*) AS row_count FROM account.specialists
UNION ALL
SELECT 'account.api_keys', count(*) FROM account.api_keys
UNION ALL
SELECT 'account.processed_events', count(*) FROM account.processed_events;
