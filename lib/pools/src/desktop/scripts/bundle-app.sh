#!/usr/bin/env bash
# Build, package, and sign the Eloquent Pool .app bundle.
#
# The XPC runtime service is the security-critical piece — it MUST be
# packaged as a proper .xpc bundle inside Contents/XPCServices/ and
# signed with EloquentPoolRuntime.entitlements. See spec §13.6 for why
# this packaging matters: launchd is the only thing that can spawn a
# process with a freshly-installed sandbox, and launchd only does so
# for properly-shaped XPC service bundles.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SIGNING_IDENTITY="${SIGNING_IDENTITY:-Developer ID Application: Eloquent Analytics}"
BUILD_DIR="${BUILD_DIR:-.build}"
DIST_DIR="${DIST_DIR:-dist}"
APP_NAME="EloquentPool.app"
SERVICE_NAME="EloquentPoolRuntime.xpc"

# 1. Build both binaries with the pinned toolchain.
swift build -c release --arch arm64

APP_BIN="$BUILD_DIR/release/EloquentPoolApp"
SERVICE_BIN="$BUILD_DIR/release/EloquentPoolRuntimeService"

[[ -f "$APP_BIN" ]] || { echo "missing $APP_BIN"; exit 1; }
[[ -f "$SERVICE_BIN" ]] || { echo "missing $SERVICE_BIN"; exit 1; }

# 2. Assemble the .app bundle.
mkdir -p "$DIST_DIR"
APP_BUNDLE="$DIST_DIR/$APP_NAME"
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/Resources"
mkdir -p "$APP_BUNDLE/Contents/XPCServices"

cp Info.plist "$APP_BUNDLE/Contents/Info.plist"
cp "$APP_BIN" "$APP_BUNDLE/Contents/MacOS/EloquentPoolApp"

# 3. Assemble the .xpc bundle for the runtime service.
SERVICE_BUNDLE="$APP_BUNDLE/Contents/XPCServices/$SERVICE_NAME"
mkdir -p "$SERVICE_BUNDLE/Contents/MacOS"
cp RuntimeService-Info.plist "$SERVICE_BUNDLE/Contents/Info.plist"
cp "$SERVICE_BIN" "$SERVICE_BUNDLE/Contents/MacOS/EloquentPoolRuntimeService"

# 4. Copy the bundled inference runtime (Ollama) inside the XPC
#    service's Resources/. The service is its only consumer; placing
#    it here means the file is inside the service's container scope.
if [[ -n "${OLLAMA_BINARY:-}" && -f "$OLLAMA_BINARY" ]]; then
    mkdir -p "$SERVICE_BUNDLE/Contents/Resources"
    cp "$OLLAMA_BINARY" "$SERVICE_BUNDLE/Contents/Resources/ollama"
    chmod +x "$SERVICE_BUNDLE/Contents/Resources/ollama"
fi

# 5. Sign innermost first (Ollama, then service bundle, then app).
if [[ -f "$SERVICE_BUNDLE/Contents/Resources/ollama" ]]; then
    codesign \
        --sign "$SIGNING_IDENTITY" \
        --options runtime \
        --timestamp \
        --identifier "com.eloquentanalytics.pool.runtime.ollama" \
        "$SERVICE_BUNDLE/Contents/Resources/ollama"
fi

# 6. Sign the XPC service bundle with its OWN entitlements file.
#    This is the load-bearing security step. See spec §13.6.
codesign \
    --sign "$SIGNING_IDENTITY" \
    --options runtime \
    --entitlements EloquentPoolRuntime.entitlements \
    --timestamp \
    --identifier "com.eloquentanalytics.pool.runtime" \
    "$SERVICE_BUNDLE"

# 7. Sign the app bundle with the app-shell entitlements.
codesign \
    --sign "$SIGNING_IDENTITY" \
    --options runtime \
    --entitlements EloquentPool.entitlements \
    --timestamp \
    --identifier "com.eloquentanalytics.pool" \
    "$APP_BUNDLE"

# 8. Verify the assembled bundle. Spec assertions:
#    - The XPC service bundle exists and is signed.
#    - The XPC service entitlements do NOT include network.client.
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

ENTS="$(codesign -d --entitlements - "$SERVICE_BUNDLE" 2>/dev/null || true)"
if echo "$ENTS" | grep -q "com.apple.security.network.client"; then
    echo "FATAL: XPC service has network.client entitlement — verification stack broken"
    exit 2
fi

echo "OK: $APP_BUNDLE"
