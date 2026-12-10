#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
OUTPUT="${1:-}"
NODE_RUNTIME="${2:-}"
ORIGINAL_REPO="${3:-}"
NODE_SHA256_EXPECTED="${4:-}"
R6D_APP="${DPM_R6D_CANDIDATE_APP:-}"
SPARKLE_XCF="${DPM_SPARKLE_XCFRAMEWORK:-}"
NODE="$NODE_RUNTIME/node/bin/node"
[[ $# -eq 4 && "$OUTPUT" = /* && "$NODE_RUNTIME" = /* && "$ORIGINAL_REPO" = /* &&
   "$NODE_SHA256_EXPECTED" =~ ^[a-f0-9]{64}$ && "$R6D_APP" = /* && "$SPARKLE_XCF" = /* &&
   -d "$R6D_APP/Contents/Frameworks/Sparkle.framework" && -f "$R6D_APP/Contents/Resources/Sparkle-LICENSE.txt" && -d "$SPARKLE_XCF" ]] || {
  echo "Usage: DPM_R6D_CANDIDATE_APP=... DPM_SPARKLE_XCFRAMEWORK=... build-r7a-qa-candidate.sh NEW_OUTPUT.app PINNED_NODE_RUNTIME ABSOLUTE_REPO NODE_SHA256" >&2
  exit 2
}
[[ "$(cd "$ORIGINAL_REPO" && pwd -P)" = "$ROOT" ]]
BUILD_ROOT="$(/usr/bin/mktemp -d /private/tmp/dpm-r7a-build.XXXXXX)"
"$NODE" "$SCRIPT_DIR/prepare-r7a-swift-package.mjs" "$ROOT" "$R6D_APP" "$SPARKLE_XCF" "$BUILD_ROOT/swift-package"
export DPM_PRODUCT_BUILD_ROOT="$BUILD_ROOT/build"
export DPM_SWIFT_PACKAGE_PATH="$BUILD_ROOT/swift-package/swift-source/desktop/app-shell"
export DPM_SPARKLE_FRAMEWORK_PATH="$R6D_APP/Contents/Frameworks/Sparkle.framework"
export DPM_SPARKLE_LICENSE_PATH="$R6D_APP/Contents/Resources/Sparkle-LICENSE.txt"
export DPM_PRODUCT_BUILD_CONFIGURATION=r7a-qa
"$SCRIPT_DIR/build-product-app.sh" "$OUTPUT" "$NODE_RUNTIME" "$ORIGINAL_REPO" "$NODE_SHA256_EXPECTED"
echo "QA_BUILD_ROOT=$BUILD_ROOT"
