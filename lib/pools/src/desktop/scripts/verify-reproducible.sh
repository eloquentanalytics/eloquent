#!/usr/bin/env bash
# Reproducible-build verification — anyone with the tagged source commit
# and the pinned Swift toolchain should produce a byte-identical binary
# to the published release.
#
# Usage:
#   scripts/verify-reproducible.sh <tagged-commit> <expected-binary-sha256>
#
# Exits 0 on match, 1 on mismatch. Run on a clean checkout.

set -euo pipefail

if [[ $# -ne 2 ]]; then
    echo "usage: $0 <commit> <expected-sha256>" >&2
    exit 64
fi

COMMIT="$1"
EXPECTED="$2"

if [[ ! -f .swift-version ]]; then
    echo "error: run from the desktop-app source root" >&2
    exit 1
fi

PINNED_TOOLCHAIN="$(cat .swift-version)"
CURRENT_TOOLCHAIN="$(swift --version | head -1 | awk '{print $NF}')"

if [[ "$PINNED_TOOLCHAIN" != "$CURRENT_TOOLCHAIN" ]]; then
    echo "error: toolchain mismatch" >&2
    echo "  pinned:  $PINNED_TOOLCHAIN" >&2
    echo "  current: $CURRENT_TOOLCHAIN" >&2
    exit 1
fi

git -c advice.detachedHead=false checkout "$COMMIT"

export SOURCE_DATE_EPOCH="$(git log -1 --format=%ct "$COMMIT")"

swift build -c release \
    --arch arm64 \
    -Xswiftc -static-stdlib \
    --build-path .build-repro

BINARY=".build-repro/release/EloquentPoolApp"
if [[ ! -f "$BINARY" ]]; then
    echo "error: built binary not found at $BINARY" >&2
    exit 1
fi

ACTUAL="$(shasum -a 256 "$BINARY" | awk '{print $1}')"

if [[ "$ACTUAL" != "$EXPECTED" ]]; then
    echo "FAIL: binary hash does not match expected"
    echo "  expected: $EXPECTED"
    echo "  actual:   $ACTUAL"
    exit 1
fi

echo "OK: reproducible build matches"
echo "  commit:  $COMMIT"
echo "  sha256:  $ACTUAL"
