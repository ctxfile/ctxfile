#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Stage a separate image. Never overwrite a notarized release with a local build.
node scripts/release-identity.mjs --check-signing
fingerprint="$CTXFILE_SIGN_IDENTITY"

sourceApp=dist/ctxfile.app
codesign --verify --strict --deep "$sourceApp"
node scripts/release-identity.mjs "$sourceApp"
bundleID="$(plutil -extract CFBundleIdentifier raw "$sourceApp/Contents/Info.plist")"
[[ "$bundleID" == dev.ctxfile.mac ]] || { echo "Expected the ctxfile release bundle." >&2; exit 1; }
stage="$(mktemp -d "$PWD/dist/release.XXXXXXXX")"
app="$stage/disk/ctxfile.app"
mkdir "$stage/disk"
ditto "$sourceApp" "$app"

sign() {
    codesign --force --timestamp --options runtime --sign "$fingerprint" "$@"
}
while IFS= read -r -d '' module; do
    sign "$module"
    codesign --verify --strict "$module"
done < <(find "$app/Contents/Resources/node_modules" -type f -name '*.node' -print0)
sign --identifier "$bundleID.node" --entitlements scripts/node.entitlements "$app/Contents/Helpers/node"
sign --entitlements scripts/app.entitlements "$app"
codesign --verify --strict --deep --verbose=2 "$app"
node scripts/smoke.mjs "$app"
ln -s /Applications "$stage/disk/Applications"
image="$stage/ctxfile.dmg"
hdiutil create -quiet -format UDZO -volname ctxfile -srcfolder "$stage/disk" "$image"
codesign --force --timestamp --identifier "$bundleID.dmg" --sign "$fingerprint" "$image"
codesign --verify --strict --verbose=2 "$image"
hdiutil verify -quiet "$image"
echo "Signed image pending notarization: $image"
