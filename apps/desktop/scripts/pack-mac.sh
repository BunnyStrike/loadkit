#!/usr/bin/env bash
# Build signed + notarized + stapled macOS artifacts (dmg + zip for x64 and arm64, plus
# latest-mac.yml) NATIVELY on a Mac. Produces apps/loadkit-desktop/release/.
# Needs, both already in the login keychain (nothing secret in the repo):
#   - a Developer ID Application cert, named by LOADKIT_MAC_IDENTITY
#     (for example "Developer ID Application: Your Name (TEAMID)")
#   - a notarytool keychain profile (default name: bunnystrike-notary)
# Run: `pnpm --filter @novalite/loadkit-desktop pack:mac`.
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "pack:mac only runs on macOS" >&2; exit 1; }

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export APPLE_KEYCHAIN_PROFILE="${APPLE_KEYCHAIN_PROFILE:-bunnystrike-notary}"

# Fail before a 10-minute build rather than shipping something unsigned/un-notarized.
: "${LOADKIT_MAC_IDENTITY:?set LOADKIT_MAC_IDENTITY to your Developer ID Application identity}"
# electron-builder wants the name without the "Developer ID Application: " prefix.
export CSC_NAME="${LOADKIT_MAC_IDENTITY#Developer ID Application: }"
security find-identity -v -p codesigning | grep -qF "$LOADKIT_MAC_IDENTITY" \
  || { echo "Developer ID Application cert not found in the keychain" >&2; exit 1; }
xcrun notarytool history --keychain-profile "$APPLE_KEYCHAIN_PROFILE" >/dev/null \
  || { echo "notarytool keychain profile '$APPLE_KEYCHAIN_PROFILE' not usable" >&2; exit 1; }

cd "$APP_DIR"
# `pnpm release build` leaves the Linux AppImage, its feed and the build record in release/, and
# `publish` / `publish-mac` need them (the controller suite gate is keyed by the record), so clear
# release/ in place and keep those three rather than wiping the folder.
mkdir -p release
find release -mindepth 1 -maxdepth 1 ! -name 'Loadkit-*.AppImage' ! -name latest-linux.yml ! -name build-record.json -exec rm -rf {} +
pnpm exec electron-vite build
# An .npmrc Electron mirror pin (the old castLabs 33.2.1+wvcus one shipped Node 20 and
# crashed on startup, no node:sqlite) reaches electron-builder as npm_config_electron_*.
# electron-builder-stock.mjs strips those overrides; the assert refuses to ship anything
# that is not the Electron pinned in package.json.
node scripts/electron-builder-stock.mjs --mac dmg zip --x64 --arm64 --publish never
node scripts/assert-packaged-electron.mjs release/mac/Loadkit.app release/mac-arm64/Loadkit.app
bash scripts/notarize-dmgs.sh

echo "done:"
ls -lh release/*.dmg release/*.zip release/latest-mac.yml
