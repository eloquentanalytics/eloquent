#!/usr/bin/env python3
"""
Merge key=value pairs into a Render service's environment without dropping other vars.

Render's GET /v1/services/{id}/env-vars is paginated (default limit=20). You MUST fetch
every page (cursor from the last item) before PUT, or PUT will delete vars not in the payload.

Usage:
  export RENDER_API_KEY=...   # ~/.render/cli.yaml → api.key, or dashboard API key
  python3 scripts/render-merge-env.py --service-id srv-xxx --set KEY=VAL [--set KEY2=VAL2 ...]

See .claude/skills/deploy-production.md § Setting Render env vars safely.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def fetch_all_env_vars(api_key: str, service_id: str) -> dict[str, str]:
    """Return key -> value for all env vars (handles pagination)."""
    base = f"https://api.render.com/v1/services/{service_id}/env-vars"
    by_key: dict[str, str] = {}
    cursor: str | None = None

    while True:
        q = "limit=100"
        if cursor:
            q += "&cursor=" + urllib.parse.quote(cursor, safe="")
        url = f"{base}?{q}"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {api_key}"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            batch = json.load(resp)

        if not batch:
            break

        for row in batch:
            ev = row["envVar"]
            by_key[ev["key"]] = ev["value"]

        if len(batch) < 100:
            break
        cursor = batch[-1].get("cursor")
        if not cursor:
            break

    return by_key


def put_all_env_vars(api_key: str, service_id: str, by_key: dict[str, str]) -> None:
    url = f"https://api.render.com/v1/services/{service_id}/env-vars"
    payload = [{"key": k, "value": v} for k, v in sorted(by_key.items())]
    data = json.dumps(payload).encode()
    req = urllib.request.Request(
        url,
        data=data,
        method="PUT",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=240) as resp:
        if resp.status != 200:
            raise RuntimeError(f"PUT failed: HTTP {resp.status}")


def parse_set(s: str) -> tuple[str, str]:
    if "=" not in s:
        raise ValueError(f"Expected KEY=VALUE, got: {s!r}")
    k, v = s.split("=", 1)
    if not k:
        raise ValueError(f"Empty key in: {s!r}")
    return k, v


def main() -> int:
    p = argparse.ArgumentParser(description="Merge Render service env vars (paginated GET + full PUT).")
    p.add_argument("--service-id", required=True, help="Render service id, e.g. srv-d73sg62dbo4c738ivfog")
    p.add_argument(
        "--set",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="Variable to set or overwrite (repeatable)",
    )
    args = p.parse_args()

    api_key = os.environ.get("RENDER_API_KEY", "").strip()
    if not api_key:
        print("error: set RENDER_API_KEY (e.g. from ~/.render/cli.yaml api.key)", file=sys.stderr)
        return 1

    updates = {}
    for item in args.set:
        k, v = parse_set(item)
        updates[k] = v

    if not updates:
        print("error: pass at least one --set KEY=VALUE", file=sys.stderr)
        return 1

    by_key = fetch_all_env_vars(api_key, args.service_id)
    by_key.update(updates)
    put_all_env_vars(api_key, args.service_id, by_key)
    print(f"OK: merged {len(updates)} var(s); PUT {len(by_key)} total keys on {args.service_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
