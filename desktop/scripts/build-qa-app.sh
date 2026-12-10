#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
RUNTIME_PACKAGE="$ROOT/desktop/runtime-host"
APP_PACKAGE="$ROOT/desktop/app-shell"
QA_ROOT="$ROOT/.codex-validation"
TARGET="${DPM_QA_APP_TARGET:-$QA_ROOT/app-bundle/DPMDesktop.app}"
STAGING_ROOT="${DPM_QA_APP_STAGING_ROOT:-$QA_ROOT/app-staging}"
CACHE="$QA_ROOT/module-cache"
RUNTIME_SCRATCH="$QA_ROOT/runtime-host"
APP_SCRATCH="$QA_ROOT/app-shell"
TEMPLATE="$SCRIPT_DIR/templates/Info.plist"
DPM_QA_BUNDLE_IDENTIFIER="${DPM_QA_BUNDLE_IDENTIFIER:-com.dpm.desktop.qa}"
FIXTURE_SOURCE="$RUNTIME_PACKAGE/Sources/DPMRuntimeHostCore/Resources/QAFixture/control-protocol-fixture.mjs"
FIXTURE_SHA256="f4b643c1a69cbcbc018fd61d339db5061de03492e0d7c536321a029ec6eaa8dc"
HTTP_FIXTURE_SOURCE="$RUNTIME_PACKAGE/Sources/DPMRuntimeHostCore/Resources/QAFixture/streamable-http-fixture.mjs"
HTTP_FIXTURE_SHA256="c5b7f7bfb6fbaeb06aabc444b3069fc2fc5f16122f4da22db63691aa0d65877c"
DPM_QA_FORMAL_RUNTIME_ROOT="${DPM_QA_FORMAL_RUNTIME_ROOT:-}"
DPM_QA_CREATE_WORK_COPY_RUNTIME_ROOT="${DPM_QA_CREATE_WORK_COPY_RUNTIME_ROOT:-}"
MCP_NODE_MODULES="$DPM_QA_FORMAL_RUNTIME_ROOT/app/node_modules"

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

for required in DPM_QA_FORMAL_RUNTIME_ROOT; do
  [[ -n "${!required:-}" ]] || fail "$required is required; source an explicit local QA config first"
done

[[ -f "$FIXTURE_SOURCE" ]] || fail 'QA fixture source is missing'
ACTUAL_FIXTURE_SHA256="$(/usr/bin/shasum -a 256 "$FIXTURE_SOURCE" | awk '{print $1}')"
[[ "$ACTUAL_FIXTURE_SHA256" = "$FIXTURE_SHA256" ]] || fail "fixture source SHA256 mismatch (actual $ACTUAL_FIXTURE_SHA256)"
[[ -f "$HTTP_FIXTURE_SOURCE" ]] || fail 'QA HTTP fixture source is missing'
ACTUAL_HTTP_FIXTURE_SHA256="$(/usr/bin/shasum -a 256 "$HTTP_FIXTURE_SOURCE" | awk '{print $1}')"
[[ "$ACTUAL_HTTP_FIXTURE_SHA256" = "$HTTP_FIXTURE_SHA256" ]] || fail "QA HTTP fixture source SHA256 mismatch (actual $ACTUAL_HTTP_FIXTURE_SHA256)"
[[ -n "$MCP_NODE_MODULES" && -d "$MCP_NODE_MODULES/@modelcontextprotocol/sdk/dist/esm/server" ]] || fail 'installed MCP SDK is required for QA Streamable HTTP fixture'
python3 - "$MCP_NODE_MODULES/@modelcontextprotocol/sdk/package.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as source:
    version = json.load(source).get("version")
if version != "1.30.0":
    raise SystemExit(f"QA fixture requires the installed MCP SDK 1.30.0, found {version}")
PY
[[ -f "$TEMPLATE" ]] || fail 'versioned Info.plist template is missing'
if [[ -n "$DPM_QA_FORMAL_RUNTIME_ROOT" ]]; then
  [[ "$DPM_QA_FORMAL_RUNTIME_ROOT" = /* && -d "$DPM_QA_FORMAL_RUNTIME_ROOT" ]] || fail 'DPM_QA_FORMAL_RUNTIME_ROOT must name an absolute built runtime directory'
  python3 - "$DPM_QA_FORMAL_RUNTIME_ROOT/runtime-manifest.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as source:
    manifest = json.load(source)
if manifest.get("formalSourceBaseRevision") != "9716d156f02f38ebaf4c19fc1c8dd89aa66ba77e":
    raise SystemExit("formal runtime source baseline mismatch")
if manifest.get("toolCallPolicy") != "QA_TRACKED_READ_ONLY:get_document_info":
    raise SystemExit("formal runtime does not carry the hard-disabled tools/call policy")
if manifest.get("runtimeEntrypoint") != "app/dist/src/mcp/http.js":
    raise SystemExit("formal runtime entrypoint mismatch")
PY
  [[ -x "$DPM_QA_FORMAL_RUNTIME_ROOT/node/bin/node" && -f "$DPM_QA_FORMAL_RUNTIME_ROOT/app/dist/src/mcp/http.js" ]] || fail 'controlled formal runtime is incomplete'
fi
[[ ! -f "$DPM_QA_FORMAL_RUNTIME_ROOT/app/dist/tests/qa/create-work-copy-http-launcher.js" ]] || fail 'formal Release runtime must not carry the QA launcher'

mkdir -p "$QA_ROOT/logs" "$QA_ROOT/app-bundle" "$STAGING_ROOT"

DEFAULT_TARGET="$QA_ROOT/app-bundle/DPMDesktop.app"
if [[ "$TARGET" = "$DEFAULT_TARGET" ]]; then
  # The shared default App cannot be replaced while any same-name instance is active.
  set +e
  pgrep -x DPMDesktop >/dev/null 2>&1
  PROCESS_STATUS=$?
  set -e
  case "$PROCESS_STATUS" in
    0) fail 'a DPMDesktop process is running; quit it normally before building/replacing the QA app' ;;
    1) ;;
    *) fail "could not confirm DPMDesktop process state (pgrep exit $PROCESS_STATUS)" ;;
  esac
else
  [[ ! -e "$TARGET" ]] || fail 'isolated QA App target already exists; refusing to replace it'
fi

RUN_ID="$(/bin/date -u +%Y%m%dT%H%M%SZ)-$$"
STAGE="$STAGING_ROOT/DPMDesktop.app.$RUN_ID"
BACKUP=""
cleanup() { [[ -z "$STAGE" || ! -e "$STAGE" ]] || /bin/rm -rf "$STAGE"; }
trap cleanup EXIT

export TMPDIR="${TMPDIR:-/private/tmp}"
export CLANG_MODULE_CACHE_PATH="$CACHE"

printf '== Runtime Host release build ==\n'
swift build --disable-sandbox --package-path "$RUNTIME_PACKAGE" --scratch-path "$RUNTIME_SCRATCH" -c release --product dpm-runtime-host
printf '== App Shell release build ==\n'
swift build --disable-sandbox --package-path "$APP_PACKAGE" --scratch-path "$APP_SCRATCH" -c release -Xswiftc -DDPM_QA_BUILD --product DPMDesktop

APP_BIN="$APP_SCRATCH/arm64-apple-macosx/release"
EXECUTABLE="$APP_BIN/DPMDesktop"
[[ -f "$EXECUTABLE" && -x "$EXECUTABLE" ]] || fail "fresh SwiftPM executable missing: $EXECUTABLE"
RESOURCE_BUNDLES=("$APP_BIN"/*.bundle)
[[ -d "${RESOURCE_BUNDLES[0]}" ]] || fail 'SwiftPM resource bundles are missing from App Shell release output'

/bin/mkdir -p "$STAGE/Contents/MacOS" "$STAGE/Contents/Resources"
/bin/cp "$EXECUTABLE" "$STAGE/Contents/MacOS/DPMDesktop"
for bundle in "${RESOURCE_BUNDLES[@]}"; do
  /usr/bin/ditto "$bundle" "$STAGE/Contents/Resources/$(basename "$bundle")"
done
if [[ -n "$DPM_QA_FORMAL_RUNTIME_ROOT" ]]; then
  /usr/bin/ditto "$DPM_QA_FORMAL_RUNTIME_ROOT" "$STAGE/Contents/Resources/DPMRuntime"
fi
/bin/cp "$TEMPLATE" "$STAGE/Contents/Info.plist"
printf 'APPL????' > "$STAGE/Contents/PkgInfo"

# plistlib safely escapes local paths; no personal path is stored in the template.
python3 - "$STAGE/Contents/Info.plist" "$DPM_QA_BUNDLE_IDENTIFIER" <<'PYPLIST'
import plistlib, sys
path, bundle_identifier = sys.argv[1:]
with open(path, 'rb') as source: info = plistlib.load(source)
info['CFBundleIdentifier'] = bundle_identifier
with open(path, 'wb') as output: plistlib.dump(info, output, fmt=plistlib.FMT_XML, sort_keys=True)
PYPLIST

RESOURCE_ROOT="$STAGE/Contents/Resources"
python3 - "$RESOURCE_ROOT" <<'PY'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1])
manifest = root / "QA-RESOURCE-SHA256SUMS.txt"
entries = []
for path in sorted(p for p in root.rglob("*") if p.is_file() and p != manifest):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    entries.append(f"{digest}  {path.relative_to(root).as_posix()}\n")
manifest.write_text("".join(entries), encoding="utf-8")
PY

[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$STAGE/Contents/Info.plist")" = DPMDesktop ]] || fail 'CFBundleExecutable mismatch'
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$STAGE/Contents/Info.plist")" = "$DPM_QA_BUNDLE_IDENTIFIER" ]] || fail 'Bundle Identifier mismatch'
[[ -f "$RESOURCE_ROOT/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/control-protocol-fixture.mjs" ]] || fail 'bundled QA fixture missing'
[[ "$(/usr/bin/shasum -a 256 "$RESOURCE_ROOT/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/control-protocol-fixture.mjs" | awk '{print $1}')" = "$FIXTURE_SHA256" ]] || fail 'bundled fixture SHA256 mismatch'
[[ -f "$RESOURCE_ROOT/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/streamable-http-fixture.mjs" ]] || fail 'bundled QA HTTP fixture missing'
[[ "$(/usr/bin/shasum -a 256 "$RESOURCE_ROOT/DPMRuntimeHost_DPMRuntimeHostCore.bundle/QAFixture/streamable-http-fixture.mjs" | awk '{print $1}')" = "$HTTP_FIXTURE_SHA256" ]] || fail 'bundled QA HTTP fixture SHA256 mismatch'
if [[ -n "$DPM_QA_FORMAL_RUNTIME_ROOT" ]]; then
  [[ -x "$RESOURCE_ROOT/DPMRuntime/node/bin/node" && -f "$RESOURCE_ROOT/DPMRuntime/app/dist/src/mcp/http.js" ]] || fail 'bundled controlled formal HTTP runtime missing'
fi
python3 - "$RESOURCE_ROOT" <<'PY'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1])
for line in (root / "QA-RESOURCE-SHA256SUMS.txt").read_text().splitlines():
    expected, relative = line.split("  ", 1)
    path = (root / relative).resolve(strict=True)
    if root.resolve() not in path.parents or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise SystemExit(f"resource SHA256 mismatch: {relative}")
print("All bundled resources match QA-RESOURCE-SHA256SUMS.txt")
PY
/usr/bin/plutil -lint "$STAGE/Contents/Info.plist"

# Sign only after all bundle bytes are final. All following operations are read-only.
/usr/bin/codesign --force --deep --sign - "$STAGE"
/usr/bin/codesign --verify --deep --strict "$STAGE"

# Recheck immediately before swapping. Only the shared default path uses backup replacement.
if [[ "$TARGET" = "$DEFAULT_TARGET" ]]; then
  set +e
  pgrep -x DPMDesktop >/dev/null 2>&1
  PROCESS_STATUS=$?
  set -e
  [[ "$PROCESS_STATUS" = 1 ]] || fail "DPMDesktop process state changed or could not be confirmed (pgrep exit $PROCESS_STATUS)"
fi
if [[ -e "$TARGET" && "$TARGET" = "$DEFAULT_TARGET" ]]; then
  [[ -d "$TARGET/Contents" && -x "$TARGET/Contents/MacOS/DPMDesktop" ]] || fail 'existing target app is incomplete; refusing to replace it'
  /usr/bin/codesign --verify --deep --strict "$TARGET" || fail 'existing target app failed strict signature verification; refusing to replace it'
  /usr/bin/plutil -lint "$TARGET/Contents/Info.plist" || fail 'existing target plist is invalid; refusing to replace it'
  BACKUP="$QA_ROOT/app-bundle/DPMDesktop.app.backup.$RUN_ID"
  /bin/mv "$TARGET" "$BACKUP"
elif [[ -e "$TARGET" ]]; then
  fail 'isolated QA App target appeared during build; refusing to replace it'
fi
if ! /bin/mv "$STAGE" "$TARGET"; then
  [[ -z "$BACKUP" ]] || /bin/mv "$BACKUP" "$TARGET"
  fail 'could not install verified staging app; previous target restore attempted'
fi
STAGE=""

# Final target checks are read-only; no bundle mutation follows signing.
/usr/bin/codesign --verify --deep --strict "$TARGET"
/usr/bin/plutil -lint "$TARGET/Contents/Info.plist"
python3 - "$TARGET/Contents/Resources" <<'PY'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1])
for line in (root / "QA-RESOURCE-SHA256SUMS.txt").read_text().splitlines():
    expected, relative = line.split("  ", 1)
    path = (root / relative).resolve(strict=True)
    if root.resolve() not in path.parents or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise SystemExit(f"resource SHA256 mismatch: {relative}")
print("All final target resources match QA-RESOURCE-SHA256SUMS.txt")
PY
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$TARGET/Contents/Info.plist")" = "$(basename "$TARGET/Contents/MacOS/DPMDesktop")" ]] || fail 'final executable name does not match plist'
printf 'QA_APP=%s\nNODE_SHA256=%s\nFIXTURE_SHA256=%s\nHTTP_FIXTURE_SHA256=%s\n' "$TARGET" "bundled" "$ACTUAL_FIXTURE_SHA256" "$ACTUAL_HTTP_FIXTURE_SHA256"
