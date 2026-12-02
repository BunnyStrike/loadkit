#!/usr/bin/env bash
# Sign, notarize and staple the dmgs in release/, then refresh their entries in latest-mac.yml.
# electron-builder notarizes the .app (so the zip and the app inside the dmg are fine) but
# leaves the dmg container unsigned (dmg.sign defaults to false), so a downloaded dmg would
# show "no usable signature" to spctl and carry no ticket. Called by pack-mac.sh.
set -euo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/release"
IDENTITY="${LOADKIT_MAC_IDENTITY:?set LOADKIT_MAC_IDENTITY to your Developer ID Application identity}"
PROFILE="${APPLE_KEYCHAIN_PROFILE:-bunnystrike-notary}"

for dmg in Loadkit-*.dmg; do
  echo "▸ $dmg: sign"
  codesign --force --sign "$IDENTITY" --timestamp "$dmg"
  echo "▸ $dmg: notarize (waits)"
  xcrun notarytool submit "$dmg" --keychain-profile "$PROFILE" --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
done

# Stapling rewrote the dmgs, so the sha512/size latest-mac.yml recorded for them are stale.
node - <<'JS'
const fs = require("fs"), crypto = require("crypto");
let feed = fs.readFileSync("latest-mac.yml", "utf8");
for (const m of [...feed.matchAll(/- url: (\S+\.dmg)\n {4}sha512: \S+\n {4}size: \d+/g)]) {
  const buf = fs.readFileSync(m[1]);
  const sha = crypto.createHash("sha512").update(buf).digest("base64");
  feed = feed.replace(m[0], `- url: ${m[1]}\n    sha512: ${sha}\n    size: ${buf.length}`);
}
fs.writeFileSync("latest-mac.yml", feed);
JS
echo "▸ latest-mac.yml refreshed"
