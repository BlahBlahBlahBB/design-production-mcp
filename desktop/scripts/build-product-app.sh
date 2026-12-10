#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
SOURCE_ROOT="$ROOT"
OUTPUT="${1:-}"
NODE_RUNTIME="${2:-}"
ORIGINAL_REPO="${3:-}"
NODE_SHA256_EXPECTED="${4:-}"
REUSE_SHELL_APP="${DPM_REUSE_VERIFIED_SHELL_APP:-}"
ORIGINAL_COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
ORIGINAL_LOCK_SHA="$(/usr/bin/shasum -a 256 < "$ROOT/package-lock.json" | cut -d' ' -f1)"
HTTP_REFERENCE="$ORIGINAL_COMMIT"
BUNDLE_ID=com.dpm.desktop.plan-b-qa
DOMAIN=plan-b-qa
BUILD_CONFIGURATION=plan-b-qa
HTTP_PORT=43136
PRODUCT_SWIFT_FLAGS=(-Xswiftc -DDPM_PRODUCT_BUILD)
case "${DPM_PRODUCT_BUILD_CONFIGURATION:-plan-b-qa}" in
  plan-b-qa) ;;
  r7a-qa)
    BUNDLE_ID=com.dpm.desktop.r7a-p0-01-candidate
    DOMAIN=r7a-p0-01-candidate
    BUILD_CONFIGURATION=r7a-qa
    HTTP_PORT=43217
    PRODUCT_SWIFT_FLAGS+=(-Xswiftc -DDPM_R7_QA_BUILD)
    ;;
  *) echo "Unsupported DPM_PRODUCT_BUILD_CONFIGURATION" >&2; exit 2 ;;
esac
DESKTOP_VERSION=1.1.0
DESKTOP_BUILD=9
NODE="$NODE_RUNTIME/node/bin/node"
[[ $# -eq 4 && "$OUTPUT" = /* && "$OUTPUT" = *.app && ! -e "$OUTPUT" && ! -L "$OUTPUT" &&
   "$NODE_RUNTIME" = /* && -x "$NODE" && -f "$NODE_RUNTIME/node/LICENSE" && "$ORIGINAL_REPO" = /* &&
   "$NODE_SHA256_EXPECTED" =~ ^[a-f0-9]{64}$ ]] || {
  echo "Usage: build-product-app.sh NEW_OUTPUT.app PINNED_NODE_RUNTIME ABSOLUTE_ORIGINAL_REPO NODE_SHA256" >&2
  exit 2
}
[[ "$(cd "$ORIGINAL_REPO" && pwd -P)" = "$ROOT" ]]
[[ "$(/usr/bin/shasum -a 256 < "$NODE" | cut -d' ' -f1)" = "$NODE_SHA256_EXPECTED" ]]
/usr/bin/codesign --verify --strict "$NODE"
if [[ -n "$REUSE_SHELL_APP" ]]; then
  [[ "$REUSE_SHELL_APP" = /* && "$REUSE_SHELL_APP" = *.app && -d "$REUSE_SHELL_APP" && ! -L "$REUSE_SHELL_APP" ]] || {
    echo "DPM_REUSE_VERIFIED_SHELL_APP must name an absolute, existing candidate App" >&2
    exit 2
  }
fi

# Capture exact dirty candidate bytes; never use git archive or historical dist.
[[ -f "$ROOT/src/mcp/product-runtime.ts" && -f "$ROOT/src/executor/execution-coordinator.ts" ]]


STAGING="$(mktemp -d /private/tmp/dpm-plan-b-app.XXXXXX)"
trap 'rm -rf "$STAGING"' EXIT
BUILD_ID="$(uuidgen | tr '[:upper:]' '[:lower:]')"
SOURCE_IDENTITY="$STAGING/SourceIdentity.json"
APP_STAGE="$STAGING/DPMDesktop.app"
STAGED_RUNTIME="$APP_STAGE/Contents/Resources/DPMRuntime"
APP_PAYLOAD="$STAGED_RUNTIME/app"
BUILD_ROOT="${DPM_PRODUCT_BUILD_ROOT:-$STAGING/build}"
export CLANG_MODULE_CACHE_PATH="${CLANG_MODULE_CACHE_PATH:-$BUILD_ROOT/module-cache}"
mkdir -p "$APP_STAGE/Contents/MacOS" "$APP_PAYLOAD" "$STAGED_RUNTIME/node/bin" "$BUILD_ROOT"
"$NODE" "$SCRIPT_DIR/artifact-identity.mjs" source "$SOURCE_ROOT" "$SOURCE_IDENTITY" "$BUILD_ID" "$BUILD_CONFIGURATION" "$DOMAIN"

ORIGINAL="$STAGING/original"
mkdir "$ORIGINAL"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/tsconfig.json" "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.md" "$ORIGINAL/"
cp -R "$ROOT/src" "$ROOT/tests" "$ROOT/types" "$ROOT/bin" "$ORIGINAL/"

[[ "$(/usr/bin/shasum -a 256 < "$ORIGINAL/package-lock.json" | cut -d' ' -f1)" = "$ORIGINAL_LOCK_SHA" ]]
[[ "$(git -C "$ORIGINAL_REPO" rev-parse "$ORIGINAL_COMMIT:src/illustrator/core/ie3jp/LICENSE")" = 746efc251d52e88a06fea0c801af947addf2afa7 ]]
ORIGINAL_TREE="candidate-working-tree; see sourceInputSHA256"
npm_cli="$(command -v npm)"
npm_args=(--ignore-scripts --no-audit --no-fund)
if [[ -n "${DPM_PLAN_B_NPM_CACHE:-}" ]]; then
  npm_args+=(--offline --cache "$DPM_PLAN_B_NPM_CACHE")
fi
(cd "$ORIGINAL" && "$NODE" "$npm_cli" ci "${npm_args[@]}" &&
  "$NODE" node_modules/typescript/bin/tsc -p tsconfig.json &&
  "$NODE" -e "require('fs').cpSync('src/illustrator/core/ie3jp/jsx', 'dist/src/illustrator/core/ie3jp/jsx', {recursive:true})")
cp "$ORIGINAL/package.json" "$ORIGINAL/package-lock.json" "$ORIGINAL/LICENSE" "$ORIGINAL/THIRD_PARTY_NOTICES.md" "$APP_PAYLOAD/"
cp -R "$ORIGINAL/bin" "$APP_PAYLOAD/bin"
mkdir -p "$APP_PAYLOAD/dist" "$APP_PAYLOAD/src/illustrator/core/ie3jp" "$APP_PAYLOAD/licenses"
cp "$ORIGINAL/src/illustrator/core/ie3jp/LICENSE" "$APP_PAYLOAD/src/illustrator/core/ie3jp/LICENSE"
(cd "$SCRIPT_DIR/distribution-licenses" && /usr/bin/shasum -a 256 -c SHA256SUMS)
cp "$SCRIPT_DIR/distribution-licenses/"*.txt "$APP_PAYLOAD/licenses/"
cp -R "$ORIGINAL/dist/src" "$APP_PAYLOAD/dist/src"
(cd "$APP_PAYLOAD" && "$NODE" "$npm_cli" ci --omit=dev "${npm_args[@]}")
diff -qr "$ORIGINAL/dist/src" "$APP_PAYLOAD/dist/src"
diff -qr "$ORIGINAL/src/illustrator/core/ie3jp/jsx" "$APP_PAYLOAD/dist/src/illustrator/core/ie3jp/jsx"

cp -p "$NODE" "$STAGED_RUNTIME/node/bin/node"
cp "$NODE_RUNTIME/node/LICENSE" "$STAGED_RUNTIME/node/LICENSE"
/usr/bin/codesign --force --sign - "$STAGED_RUNTIME/node/bin/node"
/usr/bin/codesign --verify --strict "$STAGED_RUNTIME/node/bin/node"
APP_BIN="$BUILD_ROOT/app-shell/release"
SPARKLE_FRAMEWORK_PATH="${DPM_SPARKLE_FRAMEWORK_PATH:-$APP_BIN/Sparkle.framework}"
SPARKLE_LICENSE_PATH="${DPM_SPARKLE_LICENSE_PATH:-$BUILD_ROOT/app-shell/checkouts/Sparkle/LICENSE}"
if [[ -n "$REUSE_SHELL_APP" ]]; then
  "$NODE" "$SCRIPT_DIR/verify-reusable-shell.mjs" "$REUSE_SHELL_APP" "$ROOT" "$STAGING/ReusableShellIdentity.json"
  mkdir -p "$APP_BIN"
  SPARKLE_LICENSE_PATH="$REUSE_SHELL_APP/Contents/Resources/Sparkle-LICENSE.txt"
  cp -p "$REUSE_SHELL_APP/Contents/MacOS/DPMDesktop" "$APP_BIN/DPMDesktop"
  /usr/bin/ditto "$REUSE_SHELL_APP/Contents/Frameworks/Sparkle.framework" "$APP_BIN/Sparkle.framework"
  for bundle in "$REUSE_SHELL_APP/Contents/Resources/"*.bundle; do
    [[ -d "$bundle" ]] && /usr/bin/ditto "$bundle" "$APP_BIN/$(basename "$bundle")"
  done
else
  SWIFT_PACKAGE_PATH="${DPM_SWIFT_PACKAGE_PATH:-$ROOT/desktop/app-shell}"
  [[ "$SWIFT_PACKAGE_PATH" = /* && -f "$SWIFT_PACKAGE_PATH/Package.swift" ]] || { echo "Invalid DPM_SWIFT_PACKAGE_PATH" >&2; exit 2; }
  swift build --disable-sandbox --disable-automatic-resolution --package-path "$SWIFT_PACKAGE_PATH" \
    --scratch-path "$BUILD_ROOT/app-shell" --cache-path "$BUILD_ROOT/swiftpm-cache" \
    -c release "${PRODUCT_SWIFT_FLAGS[@]}" \
    -Xswiftc -file-prefix-map -Xswiftc "$SOURCE_ROOT=." \
    -Xswiftc -file-prefix-map -Xswiftc "$BUILD_ROOT=./build" --product DPMDesktop
fi
cp "$APP_BIN/DPMDesktop" "$APP_STAGE/Contents/MacOS/DPMDesktop"
APP_EXECUTABLE="$APP_STAGE/Contents/MacOS/DPMDesktop"
/usr/bin/strip -S "$APP_EXECUTABLE"
FRAMEWORKS="$APP_STAGE/Contents/Frameworks"
mkdir -p "$FRAMEWORKS"
/usr/bin/ditto "$SPARKLE_FRAMEWORK_PATH" "$FRAMEWORKS/Sparkle.framework"
cp "$SPARKLE_LICENSE_PATH" "$APP_STAGE/Contents/Resources/Sparkle-LICENSE.txt"
while IFS= read -r rpath; do
  case "$rpath" in
    /*/Toolchains/*|"$BUILD_ROOT"/*)
      /usr/bin/install_name_tool -delete_rpath "$rpath" "$APP_EXECUTABLE" ;;
  esac
done < <(/usr/bin/otool -l "$APP_EXECUTABLE" | awk '$1 == "cmd" { rpath = ($2 == "LC_RPATH") } rpath && $1 == "path" { print $2 }')
if ! /usr/bin/otool -l "$APP_EXECUTABLE" | awk '$1 == "path" { print $2 }' | grep -Fxq '@executable_path/../Frameworks'; then
  /usr/bin/install_name_tool -add_rpath '@executable_path/../Frameworks' "$APP_EXECUTABLE"
fi
while IFS= read -r -d '' nested; do
  /usr/bin/codesign --force --sign - "$nested"
done < <(find "$FRAMEWORKS/Sparkle.framework" -depth -type d \( -name '*.app' -o -name '*.xpc' -o -name '*.framework' \) -print0)
for bundle in "$APP_BIN"/*.bundle; do
  [[ -d "$bundle" ]] && /usr/bin/ditto "$bundle" "$APP_STAGE/Contents/Resources/$(basename "$bundle")"
done
LAUNCHER="$APP_STAGE/Contents/Resources/DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs"
[[ -f "$LAUNCHER" ]]
"$STAGED_RUNTIME/node/bin/node" --check "$LAUNCHER"

APP_ICON="$APP_BIN/DPMDesktop_DPMDesktop.bundle/AppIcon.icns"
[[ -f "$APP_ICON" ]]
cp "$APP_ICON" "$APP_STAGE/Contents/Resources/AppIcon.icns"
cp "$SCRIPT_DIR/templates/Info.plist" "$APP_STAGE/Contents/Info.plist"
printf 'APPL????' > "$APP_STAGE/Contents/PkgInfo"
python3 - "$APP_STAGE" "$SOURCE_IDENTITY" "$ORIGINAL_COMMIT" "$ORIGINAL_TREE" "$ORIGINAL_LOCK_SHA" "$HTTP_REFERENCE" "$DOMAIN" "$BUNDLE_ID" "$DESKTOP_VERSION" "$DESKTOP_BUILD" "$HTTP_PORT" <<'PY'
import datetime, hashlib, json, pathlib, plistlib, stat, sys

app, identity_path = map(pathlib.Path, sys.argv[1:3])
commit, source_tree, lock_sha, http_ref, domain, bundle_id, desktop_version, desktop_build, http_port = sys.argv[3:]
identity = json.loads(identity_path.read_text())
resources = app / 'Contents/Resources'
runtime = resources / 'DPMRuntime'

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def tree_hash(root):
    h = hashlib.sha256()
    def visit(folder):
        for path in sorted(folder.iterdir(), key=lambda item: item.name):
            rel = path.relative_to(root).as_posix()
            if path.is_symlink():
                assert path.resolve(strict=True).is_relative_to(root), f'External dependency: {path}'
                h.update(f'L {rel}\n{path.readlink()}\n'.encode())
            elif path.is_dir():
                h.update(f'D {rel}\n'.encode())
                visit(path)
            elif path.is_file():
                h.update(f'F {rel} {stat.S_IMODE(path.stat().st_mode)}\n'.encode())
                h.update(path.read_bytes())
            else:
                raise SystemExit(f'Unsupported Runtime item: {rel}')
    visit(root)
    return h.hexdigest()

p = app / 'Contents/Info.plist'
info = plistlib.loads(p.read_bytes())
info.update(CFBundleIdentifier=bundle_id, CFBundleName='DPM Desktop',
    CFBundleDisplayName='DPM Desktop', CFBundleShortVersionString=desktop_version, CFBundleVersion=desktop_build,
    DPMHTTPPort=int(http_port),
    CFBundleIconFile='AppIcon.icns',
    NSAppleEventsUsageDescription='DPM Desktop uses Adobe Illustrator for requests received by the local MCP service.',
    DPMBuildID=identity['buildId'], DPMSourceIdentitySHA256=identity['sourceFingerprint'],
    DPMRuntimeDomain=domain, DPMBuildConfiguration=identity['buildConfiguration'])
p.write_bytes(plistlib.dumps(info))

package = json.loads((runtime / 'app/package.json').read_text())
info['DPMRuntimeVersion'] = package['version']
p.write_bytes(plistlib.dumps(info))
sdk = json.loads((runtime / 'app/node_modules/@modelcontextprotocol/sdk/package.json').read_text())
assert sdk['version'] == '1.30.0'
manifest = {
    'schemaVersion': 1, 'buildId': identity['buildId'], 'runtimeDomain': domain,
    'runtimeMode': 'original-mcp', 'runtimeIdentifier': 'design-production-mcp',
    'runtimeEntrypoint': 'app/dist/src/mcp/server.js', 'controlProtocol': 'plan-b.start.stdin-jsonl-v1',
    'sourceInputSHA256': identity['sourceFingerprint'], 'coreBaseCommit': commit, 'originalSourceCommit': commit, 'originalSourceTree': source_tree, 'originalVersion': f"v{package['version']}",
    'historicalHttpReferenceCommit': http_ref, 'mcpSdkVersion': sdk['version'],
    'sourceIdentitySHA256': identity['sourceFingerprint'], 'packageLockSHA256': lock_sha,
    'nodeBinarySHA256': digest(runtime / 'node/bin/node'),
    'distSHA256': tree_hash(runtime / 'app/dist'),
    'jsxSHA256': tree_hash(runtime / 'app/dist/src/illustrator/core/ie3jp/jsx'),
    'runtimeContentSHA256': tree_hash(runtime),
}
(runtime / 'runtime-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
identity['buildFinishedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
identity['buildProducts'] = {
    'bundleIdentifier': bundle_id, 'infoPlistSHA256': digest(p),
    'desktopPreSigningSHA256': digest(app / 'Contents/MacOS/DPMDesktop'),
    'nodeExecutableSHA256': manifest['nodeBinarySHA256'],
    'runtimeContentSHA256': manifest['runtimeContentSHA256'],
    'sourceInputSHA256': identity['sourceFingerprint'], 'coreBaseCommit': commit, 'originalSourceCommit': commit, 'originalSourceTree': source_tree,
}
identity['signature'] = {'type': 'ad-hoc'}
(resources / 'BuildIdentity.json').write_text(json.dumps(identity, indent=2) + '\n')
PY
python3 "$SCRIPT_DIR/check-public-bundle.py" "$APP_STAGE" "$SOURCE_ROOT" "$BUILD_ROOT" "$STAGING"
/usr/bin/plutil -lint "$APP_STAGE/Contents/Info.plist"
/usr/bin/codesign --force --sign - "$APP_STAGE"
/usr/bin/codesign --verify --deep --strict "$APP_STAGE"
/usr/bin/codesign --verify --strict "$STAGED_RUNTIME/node/bin/node"
EXPECTED_SPARKLE='@rpath/Sparkle.framework/Versions/B/Sparkle'
SPARKLE_BINARY="$APP_STAGE/Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle"
[[ -f "$SPARKLE_BINARY" ]]
/usr/bin/otool -L "$APP_EXECUTABLE" | /usr/bin/grep -Fq "$EXPECTED_SPARKLE"
/usr/bin/otool -l "$APP_EXECUTABLE" | /usr/bin/awk '$1 == "cmd" { rpath = ($2 == "LC_RPATH") } rpath && $1 == "path" { print $2 }' | /usr/bin/grep -Fxq '@executable_path/../Frameworks'
APP_ARCHS="$(/usr/bin/lipo -archs "$APP_EXECUTABLE")"
SPARKLE_ARCHS="$(/usr/bin/lipo -archs "$SPARKLE_BINARY")"
for arch in $APP_ARCHS; do case " $SPARKLE_ARCHS " in *" $arch "*) ;; *) echo "Sparkle missing app architecture: $arch" >&2; exit 1 ;; esac; done
"$NODE" "$SCRIPT_DIR/artifact-identity.mjs" app "$APP_STAGE" "$STAGING/SignedArtifactIdentity.json"
[[ ! -e "$OUTPUT" && ! -L "$OUTPUT" ]]
/bin/mv -n "$APP_STAGE" "$OUTPUT"
[[ ! -e "$APP_STAGE" ]]
echo "PRODUCT_APP=$OUTPUT"
echo "BUILD_ID=$BUILD_ID"
echo "ORIGINAL_SOURCE_COMMIT=$ORIGINAL_COMMIT"
echo "SIGNING=ad-hoc"
