# Browser & Manual Testing — Security Hardening

Validation tests run against staging after deploying the security hardening commit (`54be711`). These tests exercise paths that automated tests cannot — real Auth0 OAuth flows, live Stripe webhooks, and external service configuration.

---

## Prerequisites

- Authenticated CLIs: `auth0`, `stripe`, `doctl`, `gh`
- Browser with an active Google account that has previously logged into the app
- SSH access to the DigitalOcean Droplet for container logs: `ssh root@<droplet> 'docker logs --tail 200 eloquent-polls'`

---

## Staging Tests

All tests below were run against `polls.eloquentanalytics.com` on 2026-03-30.

### 1. Auth0 Login Flow (JWT Verification)

**What it validates:** The full OAuth callback path — Auth0 issues an RS256-signed id_token, our server verifies the signature via JWKS, validates issuer and audience claims, upserts the user, and creates a session.

**Steps:**

1. Navigate to the app root. Confirm the landing page loads (not the dashboard).
2. Click "Sign in" — confirm redirect to Auth0 Universal Login.
3. On the Auth0 login page, verify there is **no "Sign up" link** (Phase 3 confirmation).
4. Click "Continue with Google" — select a Google account.
5. Confirm redirect back to the app dashboard with the correct email displayed and balance shown.

**Pass criteria:** Dashboard loads with authenticated user. No `{"error":"Invalid ID token"}` response.

**Discovered issue:** Auth0 applications defaulted to HS256 signing. JWKS-based verification requires RS256. Fixed via:
```bash
auth0 api patch "clients/<client_id>" --data '{"jwt_configuration":{"alg":"RS256"}}'
```
Applied to all three apps (dev, staging, production).

---

### 2. Security Headers

**What it validates:** HTTP response headers that mitigate XSS, clickjacking, MIME sniffing, and referrer leakage.

**Steps:**

```bash
curl -s -D - https://polls.eloquentanalytics.com/api/health -o /dev/null \
  | grep -iE "^(x-content-type|x-frame|x-xss|strict-transport|content-security|referrer-policy|permissions-policy)"
```

**Expected output:**

```
referrer-policy: strict-origin-when-cross-origin
x-content-type-options: nosniff
x-frame-options: DENY
x-xss-protection: 1; mode=block
```

**Pass criteria:** All four headers present with correct values.

---

### 3. Webhook Event Idempotency

**What it validates:** The `processed_events` table prevents duplicate credit grants when Stripe delivers the same webhook event more than once.

**Steps:**

1. Find a recent `checkout.session.completed` event:
   ```bash
   stripe events list --limit 5 --type checkout.session.completed
   ```

2. Find the webhook endpoint ID:
   ```bash
   stripe webhook_endpoints list
   ```

3. Resend the event (first delivery):
   ```bash
   stripe events resend <event_id> --webhook-endpoint <endpoint_id>
   ```

4. Wait 3 seconds, resend again (second delivery):
   ```bash
   stripe events resend <event_id> --webhook-endpoint <endpoint_id>
   ```

5. Check container logs on the Droplet:
   ```bash
   ssh root@<droplet> "docker logs --tail 200 eloquent-polls 2>&1 | grep <event_id>"
   ```

**Expected log output:**

```
Credit grant created: 1000 cents for cus_...       # first delivery
Duplicate webhook event skipped: evt_...            # second delivery
```

**Pass criteria:** First delivery processes the credit grant. Second delivery is deduped — `Duplicate webhook event skipped` in logs, no second credit grant created.

---

### 4. Auth0 Direct Signup Disabled

**What it validates:** The Auth0 database connection rejects email/password signups, closing an unnecessary attack surface since the app uses Google OAuth only.

**Steps:**

```bash
node --input-type=module -e "
const res = await fetch('https://dev-ymbupn5ncfbvxu3j.us.auth0.com/dbconnections/signup', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    client_id: '<AUTH0_CLIENT_ID>',
    email: 'attacker@evil.com',
    password: 'TestPass123!',
    connection: 'Username-Password-Authentication',
  }),
});
console.log('Status:', res.status);
console.log('Body:', await res.text());
"
```

**Expected output:**

```
Status: 400
Body: {"error":"public signup is disabled"}
```

**Pass criteria:** 400 status with `public signup is disabled` error.

**Also confirmed visually:** Auth0 Universal Login page shows no "Sign up" tab or link.

---

### 5. Auth0 Login Page — No Signup Tab (Visual)

**What it validates:** The Auth0 login UI does not present a signup option to users.

**Steps:**

1. Navigate to the login page (click "Sign in" from the landing page).
2. Inspect the Auth0 Universal Login page.

**Pass criteria:** Only "Continue with Google", email/password login, and "Reset password" are shown. No "Sign up" or "Don't have an account?" link is visible.

---

## Production Tests

The following subset of tests can be safely run in production. Tests that mutate billing state (webhook resend) are excluded.

### Safe to run in production

| # | Test | Notes |
|---|------|-------|
| 1 | **Auth0 Login Flow** | Sign out and sign back in via Google OAuth. Confirms JWT verification works end-to-end. Non-destructive. |
| 2 | **Security Headers** | `curl -D -` against `/api/health`. Read-only. |
| 4 | **Auth0 Direct Signup Disabled** | POST to Auth0 `/dbconnections/signup` with a fake email. Does not create any state — the request is rejected. Use the **production** `AUTH0_CLIENT_ID`. |
| 5 | **Auth0 Login Page — No Signup Tab** | Visual inspection during the login flow from test 1. |

### Do NOT run in production

| # | Test | Reason |
|---|------|--------|
| 3 | **Webhook Idempotency** | `stripe events resend` delivers a real webhook to production. The idempotency guard will prevent duplicate grants, but the first delivery may create an unintended credit grant if the event hasn't been seen before. Test only in staging with test-mode Stripe keys. |
