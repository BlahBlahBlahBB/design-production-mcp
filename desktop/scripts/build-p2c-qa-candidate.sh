#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SOURCE_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd -P)"
PRODUCT_ROOT="$(cd "$SOURCE_ROOT/.." && pwd -P)"
OUTPUT="${1:-$PRODUCT_ROOT/artifacts/p2c-qa/DPM Desktop P2-C QA Candidate.app}"
RUNTIME_ROOT="${2:-$PRODUCT_ROOT/artifacts/build-inputs/runtime-bundle}"
RUNTIME_SOURCE="$SOURCE_ROOT/runtime"
NODE="$RUNTIME_ROOT/node/bin/node"
[[ -x "$NODE" ]] || { echo "Pinned bundled Node is unavailable: $NODE" >&2; exit 2; }
NODE_SHA256="$(/usr/bin/shasum -a 256 "$NODE" | awk '{print $1}')"
mkdir -p "$(dirname "$OUTPUT")"
export DPM_SOURCE_ROOT="$SOURCE_ROOT"
export DPM_PRODUCT_RUNTIME_DOMAIN=qa-candidate
export DPM_PRODUCT_BUNDLE_IDENTIFIER=com.dpm.desktop.p2c.qa-candidate
exec "$SCRIPT_DIR/build-product-app.sh" "$OUTPUT" "$RUNTIME_ROOT" "$RUNTIME_SOURCE" "$NODE_SHA256"
