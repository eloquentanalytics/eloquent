#!/usr/bin/env bash
# Dev-only launch script. Assembles a minimal .app bundle and ad-hoc
# signs it so the app can run locally for UI sanity-checks WITHOUT
# the Developer ID certificate, notarization, or provisioning that a
# real release needs.
#
# What WORKS in dev launch:
#   - The menu bar item appears.
#   - The main window opens.
#   - The setup wizard navigates between steps.
#   - The AppCoordinator boot state machine runs.
#
# What does NOT work in dev launch:
#   - App Attest (requires real Apple Developer ID + provisioning).
#   - The XPC service's sandbox guarantees (ad-hoc signing accepts
#     entitlements but does not enforce them the same way Apple's
#     CA-rooted signature does).
#   - Any call to pools.eloquentanalytics.com (server not running).
#   - The polling daemon (no real enrollments).
#
# This is for "does the app launch and show its UI" smoke testing
# only. Real verification requires the production build pipeline.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DIST="$ROOT/dist-dev"
APP_BUNDLE="$DIST/EloquentPool.app"

swift build

APP_BIN="$ROOT/.build/debug/EloquentPoolApp"
SERVICE_BIN="$ROOT/.build/debug/EloquentPoolRuntimeService"
[[ -f "$APP_BIN" ]] || { echo "missing $APP_BIN; run swift build first"; exit 1; }
[[ -f "$SERVICE_BIN" ]] || { echo "missing $SERVICE_BIN"; exit 1; }

rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/XPCServices/EloquentPoolRuntime.xpc/Contents/MacOS"

cp Info.plist "$APP_BUNDLE/Contents/Info.plist"
cp "$APP_BIN" "$APP_BUNDLE/Contents/MacOS/EloquentPoolApp"

cp RuntimeService-Info.plist "$APP_BUNDLE/Contents/XPCServices/EloquentPoolRuntime.xpc/Contents/Info.plist"
cp "$SERVICE_BIN" "$APP_BUNDLE/Contents/XPCServices/EloquentPoolRuntime.xpc/Contents/MacOS/EloquentPoolRuntimeService"

# Ad-hoc sign so macOS will let us launch. The "-" identity is an
# explicit "no real cert" marker; the resulting binary is rejected
# by anyone else's Gatekeeper but runs locally for dev.
codesign --force --sign - "$APP_BUNDLE/Contents/XPCServices/EloquentPoolRuntime.xpc/Contents/MacOS/EloquentPoolRuntimeService"
codesign --force --sign - "$APP_BUNDLE/Contents/XPCServices/EloquentPoolRuntime.xpc"
codesign --force --sign - "$APP_BUNDLE/Contents/MacOS/EloquentPoolApp"
codesign --force --sign - "$APP_BUNDLE"

echo
echo "Built dev bundle at: $APP_BUNDLE"
echo

if [[ "${1:-}" == "--launch" ]]; then
    open "$APP_BUNDLE"
    echo "Launched. Check your menu bar for the 'circle.dotted' icon."
    echo "To stop: pkill -f EloquentPoolApp"
fi
