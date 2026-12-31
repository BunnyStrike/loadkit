#!/usr/bin/env bash
# Builds the Mac app for both arches with no signing keys, for sign-mac-ci.sh to sign: ad-hoc signatures that already
# carry electron-builder's entitlements. Writes release/ci/apps.tar and release/ci/build.json.
# Run: `pnpm --filter @novalite/loadkit-desktop pack:mac:ci`.
set -euo pipefail
[ "$(uname -s)" = "Darwin" ] || { echo "pack:mac:ci only runs on macOS" >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."

rm -rf release/mac release/mac-arm64 release/ci
pnpm exec electron-vite build
# The zip target is only here because electron-builder leaves app-update.yml out of the app without one.
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec node scripts/electron-builder-stock.mjs \
  --mac zip --x64 --arm64 --publish never -c.mac.identity=- -c.mac.notarize=false
node scripts/assert-packaged-electron.mjs release/mac/Loadkit.app release/mac-arm64/Loadkit.app

mkdir -p release/ci/x64 release/ci/arm64
mv release/mac/Loadkit.app release/ci/x64/
mv release/mac-arm64/Loadkit.app release/ci/arm64/
# A tar, because an uploaded artifact loses the frameworks' symlinks and the executable bits.
tar -cf release/ci/apps.tar -C release/ci x64 arm64
rm -rf release/ci/x64 release/ci/arm64
printf '{"version":"%s","commit":"%s"}\n' "$(node -p 'require("./package.json").version')" "$(git rev-parse HEAD)" > release/ci/build.json
