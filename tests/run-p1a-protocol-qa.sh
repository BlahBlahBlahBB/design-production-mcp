#!/bin/bash
set -euo pipefail
umask 077
BASE="$(cd "${1:?Specify the P1-A candidate directory}" && pwd -P)"
NODE="$BASE/inputs/runtime-bundle/node/bin/node"
TESTS="$BASE/source/runtime/tests"
LAYOUT="$BASE/build/test-layout"
QA="$BASE/inputs/qa-runtime"
LOGS="$BASE/logs"
CANCEL_LOG="$LOGS/swift-cancellation.log"
MODE="${2:-targeted}"
case "$MODE" in
  targeted)
    "$NODE" "$TESTS/p1a-product-integration.mjs" "$LAYOUT" "$QA" "$LOGS/targeted-results.json" "$CANCEL_LOG"
    ;;
  packaged)
    RESOURCES="$BASE/DPM Desktop P1-A Development Candidate.app/Contents/Resources"
    test -d "$RESOURCES"
    "$NODE" "$TESTS/p1a-product-integration.mjs" "$RESOURCES" "$QA" "$LOGS/packaged-protocol.json" "$CANCEL_LOG" --schema-only
    ;;
  *)
    printf 'Expected targeted or packaged mode.\n' >&2
    exit 2
    ;;
esac
