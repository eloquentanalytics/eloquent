# Account scripts

Helper scripts for local dev + smoke testing the OAuth flow.

## OAuth smoke harness

The account service's two web shells (`/` and `/app/`) gate behind Auth0 OAuth.
For automated verification you cannot just `curl` — the callback needs a real
Auth0 token exchange. The harness here uses Playwright's `storageState` pattern
to do the manual sign-in **once**, then replay the captured cookies on every
subsequent run.

### One-time setup

```
npm run oauth:setup
```

Opens a headed Chromium window pointed at `http://localhost:3300/api/auth/login`.
Sign in with Google (or any provider Auth0 exposes). When the browser settles
back on the account origin, the script saves cookies + localStorage for every
origin Playwright touched to `lib/account/.auth/storage-state.json`. That
directory is gitignored.

The account dev server must be running on `:3300` for setup to work
(`npm run dev`).

### Silent smoke run

```
npm run oauth:smoke
```

Loads the stored state into a fresh (headless) browser and asserts:

- `/app/` serves the human dashboard without bouncing
- `/api/auth/me` returns 200 + a JSON payload with `specialistId` + `email`
- `/api/specialists/<id>` returns 200 with just the session cookie (the
  regression that the `Accept session cookie on /api/*` fix targets)
- `/` serves the agent shell without bouncing

Pass `HEADED=1 npm run oauth:smoke` to watch the browser.

### Refreshing state

Auth0's universal session defaults to ~24 hours; Google's sign-in cookies last
longer. When the smoke script reports an unexpected bounce to Auth0, re-run
`npm run oauth:setup` to capture a fresh state. The state file is rewritten
in place.

### CI

Don't run this in CI today — it requires a real human sign-in once. The unit +
integration suite under `test/` and the Playwright e2e under `tests/e2e/` (which
uses the `E2E_TEST_MODE` dev-login bypass) cover the routing contract without a
real Auth0 hop.
