#!/usr/bin/env python3
"""
Restore Auth0-related env vars on Render production (eloquentpoll web service).

Uses the Auth0 CLI when it responds (same tenant as deploy skill):
  auth0 apps show 9g56qmXz0xjPykiK2valotP9pjpXZxPw --reveal-secrets --json --no-input

If the CLI hangs or fails (common in CI / headless), set before running:
  export AUTH0_PRODUCTION_CLIENT_SECRET='…'   # Auth0 Dashboard → prod app → Credentials

Session encryption secret (iron-session):
  export EP_PRODUCTION_AUTH0_SECRET='…'       # reuse previous Render value if you have it
If unset, a new secret is generated (all users must sign in again).

.render/cli.yaml → api.key is used unless RENDER_API_KEY is set.

Note: .env.local uses a *different* Auth0 application (local dev client_id). Do not copy
dev/staging client_secret onto the production Render service for the prod app id above.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

PROD_AUTH0_CLIENT_ID = "9g56qmXz0xjPykiK2valotP9pjpXZxPw"
AUTH0_DOMAIN = "dev-ymbupn5ncfbvxu3j.us.auth0.com"
AUTH0_ISSUER_BASE_URL = "https://dev-ymbupn5ncfbvxu3j.us.auth0.com"
RENDER_PROD_SERVICE_ID = "srv-d73sg62dbo4c738ivfog"


def _load_merge_module():
    root = Path(__file__).resolve().parent
    path = root / "render-merge-env.py"
    spec = importlib.util.spec_from_file_location("render_merge_env", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load render-merge-env.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _render_api_key() -> str:
    k = os.environ.get("RENDER_API_KEY", "").strip()
    if k:
        return k
    try:
        import yaml  # type: ignore

        cli = Path.home() / ".render" / "cli.yaml"
        if cli.is_file():
            data = yaml.safe_load(cli.read_text())
            return str(data.get("api", {}).get("key", "")).strip()
    except Exception:
        pass
    print("error: set RENDER_API_KEY or configure ~/.render/cli.yaml", file=sys.stderr)
    raise SystemExit(1)


def _client_secret_from_cli(timeout_s: int = 90) -> str | None:
    try:
        p = subprocess.run(
            [
                "auth0",
                "apps",
                "show",
                PROD_AUTH0_CLIENT_ID,
                "--reveal-secrets",
                "--json",
                "--no-input",
            ],
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
    except subprocess.TimeoutExpired:
        print("auth0 CLI timed out — use AUTH0_PRODUCTION_CLIENT_SECRET env or Dashboard", file=sys.stderr)
        return None
    if p.returncode != 0:
        print(p.stderr[:500] if p.stderr else "auth0 apps show failed", file=sys.stderr)
        return None
    try:
        data = json.loads(p.stdout)
    except json.JSONDecodeError:
        print("auth0 CLI did not return JSON", file=sys.stderr)
        return None
    cid = data.get("client_id")
    if cid != PROD_AUTH0_CLIENT_ID:
        print(f"unexpected client_id from CLI: {cid!r}", file=sys.stderr)
    sec = (data.get("client_secret") or "").strip()
    return sec or None


def _session_secret() -> str:
    prev = os.environ.get("EP_PRODUCTION_AUTH0_SECRET", "").strip()
    if prev:
        return prev
    p = subprocess.run(
        ["openssl", "rand", "-hex", "32"],
        capture_output=True,
        text=True,
        check=True,
    )
    new_s = p.stdout.strip()
    print(
        "WARN: generated new AUTH0_SECRET — existing sessions invalid; users must sign in again.",
        file=sys.stderr,
    )
    return new_s


def main() -> int:
    secret = os.environ.get("AUTH0_PRODUCTION_CLIENT_SECRET", "").strip() or _client_secret_from_cli()
    if not secret:
        print(
            "error: could not get client secret. Run `auth0 login` locally, then re-run, or:\n"
            "  export AUTH0_PRODUCTION_CLIENT_SECRET='(from Auth0 Dashboard → Applications → prod app)'",
            file=sys.stderr,
        )
        return 1

    auth0_secret = _session_secret()
    api_key = _render_api_key()
    mod = _load_merge_module()

    updates = {
        "AUTH0_DOMAIN": AUTH0_DOMAIN,
        "AUTH0_ISSUER_BASE_URL": AUTH0_ISSUER_BASE_URL,
        "AUTH0_CLIENT_ID": PROD_AUTH0_CLIENT_ID,
        "AUTH0_CLIENT_SECRET": secret,
        "AUTH0_SECRET": auth0_secret,
    }

    by_key = mod.fetch_all_env_vars(api_key, RENDER_PROD_SERVICE_ID)
    by_key.update(updates)
    mod.put_all_env_vars(api_key, RENDER_PROD_SERVICE_ID, by_key)
    print(f"OK: merged Auth0 keys; {len(by_key)} total env keys on {RENDER_PROD_SERVICE_ID}")
    print("Next: trigger a Manual Deploy on Render production (or POST …/deploys).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
