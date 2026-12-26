#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
runtime="$(node -p process.execPath)"
if [[ "$(node -p 'process.versions.node.split(".")[0]+":"+process.arch')" != "24:arm64" ]]; then
    echo "Use the standalone Apple silicon distribution of Node 24." >&2
    exit 1
fi
# The core of this repository, unless CTXFILE_CORE_DIR or CTXFILE_PUBLISHED_CORE=1 says otherwise. Stops here if it isn't built.
core="$(node scripts/core.mjs)"
mkdir -p dist
stage="$(mktemp -d "$PWD/dist/package.XXXXXXXX")"
cleanup() {
    node -e 'require("node:fs").rmSync(process.argv[1], { recursive: true, force: true })' "$stage"
}
trap cleanup EXIT
app="$stage/disk/ctxfile.app"
contents="$app/Contents"
res="$contents/Resources"
mkdir -p "$contents"/{MacOS,Helpers,Resources} "$stage/Icon.iconset"
swift build -c release -debug-info-format none -Xswiftc -file-prefix-map -Xswiftc "$PWD=/ctxfile"
cp .build/release/Workspace "$contents/MacOS/Workspace"
cp "$runtime" "$contents/Helpers/node"
cp "$(dirname "$runtime")/../LICENSE" "$res/Node-LICENSE"
cp Info.plist "$contents"
cp -R Resources/Providers "$res/"
cp Resources/Credits.html "$res/"
plutil -lint "$contents/Info.plist"
swift Icon.swift "$stage/Icon.iconset"
iconutil --convert icns --output "$res/ctxfile.icns" "$stage/Icon.iconset"
cp LICENSE bridge/agent.mjs bridge/dashboard.mjs defaults.json package.json package-lock.json "$res/"
npm ci --omit=dev --prefix "$res" --prefer-offline --no-audit --no-fund
# The lockfile only knows the published core. It gives way to the one chosen above, which may need no other packages.
if [[ -n "$core" ]]; then
    node --input-type=module - "$core" "$res" <<'JS'
import { readFileSync, cpSync, renameSync } from "node:fs";
import { join } from "node:path";
import { deepStrictEqual, equal } from "node:assert/strict";
import { packagesToAdd } from "./scripts/bundle.mjs";
const [, , source, resources] = process.argv;
const target = join(resources, "node_modules/ctxfile");
const manifest = root => JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
equal(manifest(source).name, "ctxfile");
equal(manifest(source).license, "Apache-2.0");
deepStrictEqual(packagesToAdd(manifest(source).dependencies, manifest(target).dependencies), []);
renameSync(target, join(resources, "../../../../published-core"));
for (const file of ["package.json", "LICENSE", "behaviors", "dist", "ui-dist", "manifest.json"]) {
    cpSync(join(source, file), join(target, file), {recursive:true, filter: path => !path.endsWith(".map")});
}
JS
fi
node_modules/.bin/esbuild bridge/main.ts --bundle --platform=node --target=node24 --format=cjs \
    --external:ctxfile --external:zod --minify --outfile="$res/bridge.cjs"
node_modules/.bin/esbuild bridge/voice/main.ts --bundle --platform=node --target=node24 --format=cjs \
    --external:ctxfile --external:zod --minify --outfile="$res/voice.cjs"
codesign --force --sign - "$contents/Helpers/node"
find "$res/node_modules" -type f -name '*.node' -exec codesign --force --sign - {} \;
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
node scripts/release-identity.mjs "$app"
node scripts/smoke.mjs "$app"
ln -s /Applications "$stage/disk/Applications"
hdiutil create -quiet -format UDZO -volname ctxfile -srcfolder "$stage/disk" "$stage/ctxfile.dmg"
if [[ -e dist/ctxfile.app ]]; then mv dist/ctxfile.app "$stage/previous.app"; fi
mv "$app" dist/ctxfile.app
mv -f "$stage/ctxfile.dmg" dist/ctxfile.dmg
echo "Built $PWD/dist/ctxfile.dmg"
