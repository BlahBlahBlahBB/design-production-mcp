#!/bin/bash
set -euo pipefail

[[ $# -eq 3 ]] || { echo "Usage: package-preview-update.sh PRODUCT_APP SPARKLE_BIN NEW_OUTPUT_DIR" >&2; exit 2; }
app="$1"
tools="$2"
output="$3"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
plist="$app/Contents/Info.plist"
account=com.dpm.desktop.sparkle.preview.v1
release_base=https://github.com/BlahBlahBlahBB/DPM-Desktop/releases/download

[[ "$app" = /* && "${app##*/}" = "DPM Desktop.app" && "$tools" = /* && "$output" = /* &&
   ! -e "$output" && ! -L "$output" ]]
/usr/bin/codesign --verify --deep --strict "$app"
read_plist() { /usr/bin/plutil -extract "$1" raw -o - "$2"; }
version="$(read_plist CFBundleShortVersionString "$plist")"
build="$(read_plist CFBundleVersion "$plist")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$build" =~ ^[0-9]+$ ]]
[[ "$(read_plist CFBundleIdentifier "$plist")" == com.dpm.desktop.plan-b-qa ]]
for key in SUFeedURL SUPublicEDKey SURequireSignedFeed SUSignedFeedFailureExpirationInterval SUVerifyUpdateBeforeExtraction; do
  [[ "$(read_plist "$key" "$plist")" == "$(read_plist "$key" "$script_dir/templates/Info.plist")" ]]
done
[[ "$(read_plist SUPublicEDKey "$plist")" == "$("$tools/generate_keys" --account "$account" -p)" ]]

staging="$(mktemp -d /private/tmp/dpm-preview-package.XXXXXX)"
trap 'rm -rf "$staging"' EXIT
mkdir -p "$staging/dmg" "$staging/output"
name="DPM-Desktop-$version-Preview-macOS-arm64"
tag="v$version-preview"
prefix="$release_base/$tag/"
assets="$staging/output"
zip="$assets/$name.zip"
feed="$assets/appcast.xml"

/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
"$tools/generate_appcast" --account "$account" --channel preview --download-url-prefix "$prefix" \
  --maximum-deltas 0 -o "$feed" "$assets"
"$tools/sign_update" --account "$account" --verify "$feed"
signature="$(python3 - "$feed" "$zip" "$prefix" "$version" "$build" <<'PY'
import pathlib, sys, xml.etree.ElementTree as ET
feed, archive = map(pathlib.Path, sys.argv[1:3])
prefix, version, build = sys.argv[3:]
items = ET.parse(feed).findall('./channel/item')
assert len(items) == 1
item = items[0]
ns = {'s': 'http://www.andymatuschak.org/xml-namespaces/sparkle'}
assert item.findtext('s:channel', namespaces=ns) == 'preview'
assert item.findtext('s:version', namespaces=ns) == build
assert item.findtext('s:shortVersionString', namespaces=ns) == version
enclosure = item.find('enclosure')
assert enclosure.get('url') == prefix + archive.name
assert int(enclosure.get('length')) == archive.stat().st_size
print(enclosure.attrib['{' + ns['s'] + '}edSignature'])
PY
)"
"$tools/sign_update" --account "$account" --verify "$zip" "$signature"

/usr/bin/ditto "$app" "$staging/dmg/DPM Desktop.app"
ln -s /Applications "$staging/dmg/Applications"
/usr/bin/hdiutil create -quiet -volname "DPM Desktop $version Preview" -srcfolder "$staging/dmg" \
  -format UDZO "$assets/$name.dmg"
/usr/bin/hdiutil verify "$assets/$name.dmg"
(
  cd "$assets"
  /usr/bin/shasum -a 256 "$name.dmg" "$name.zip" appcast.xml > SHA256SUMS.txt
)
mv -n "$assets" "$output"
[[ ! -e "$assets" ]]
