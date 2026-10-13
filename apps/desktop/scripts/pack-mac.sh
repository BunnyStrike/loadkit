#!/usr/bin/env bash
# Build signed + notarized + stapled macOS artifacts (dmg + zip for x64 and arm64, plus
# latest-mac.yml) NATIVELY on a Mac. Produces apps/loadkit-desktop/release/.
# Needs, both already in the login keychain (nothing secret in the repo):
#   - "Developer ID Application: Example Developer (V6FYX6K2TV)"  (found via mac.identity)
#   - a notarytool keychain profile (default name: bunnystrike-notary)
# Run: `pnpm --filter @novalite/loadkit-desktop pack:mac`.
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "pack:mac only runs on macOS" >&2; exit 1; }

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export APPLE_KEYCHAIN_PROFILE="${APPLE_KEYCHAIN_PROFILE:-bunnystrike-notary}"

# Fail before a 10-minute build rather than shipping something unsigned/un-notarized.
security find-identity -v -p codesigning | grep -q "Developer ID Application: Example Developer (V6FYX6K2TV)" \
  || { echo "Developer ID Application cert not found in the keychain" >&2; exit 1; }
xcrun notarytool history --keychain-profile "$APPLE_KEYCHAIN_PROFILE" >/dev/null \
  || { echo "notarytool keychain profile '$APPLE_KEYCHAIN_PROFILE' not usable" >&2; exit 1; }

cd "$APP_DIR"
rm -rf release
pnpm exec electron-vite build
# apps/loadkit-desktop/.npmrc redirects Electron downloads to the castLabs 33.2.1+wvcus
# build (kept for the podcast-studio drift guard). `pnpm run` exports it as
# npm_config_electron_*; left in place, electron-builder packages Electron 33 / Node 20,
# where the app crashes on startup (no node:sqlite). Build with stock Electron from
# package.json instead, then refuse to ship anything else.
want="$(node -p "require('./package.json').devDependencies.electron")"
env -u npm_config_electron_mirror -u npm_config_electron_custom_version \
    -u npm_config_electron_use_remote_checksums -u ELECTRON_MIRROR -u ELECTRON_CUSTOM_VERSION \
  pnpm exec electron-builder --mac dmg zip --x64 --arm64 --publish never
for app in release/mac/Loadkit.app release/mac-arm64/Loadkit.app; do
  got="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist")"
  [ "$got" = "$want" ] || { echo "$app packages Electron $got, expected $want" >&2; exit 1; }
done
echo "packaged Electron $want for both architectures"
bash scripts/notarize-dmgs.sh

echo "done:"
ls -lh release/*.dmg release/*.zip release/latest-mac.yml
