#!/bin/bash
# Signs, notarizes and packages the Mac apps that another job built. In CI this is the only step that ever holds the
# Developer ID, so it runs nothing from npm: Apple's tools, and node for the update feed.
# How a release uses it, and how to set it up: apps/desktop/MAC-SIGNING.md.
#
#   sign-mac-ci.sh <in> <out>
#     <in>   apps.tar (x64/Loadkit.app and arm64/Loadkit.app, signed ad hoc) and build.json ({version, commit})
#     <out>  Loadkit-<version>-<arch>.dmg and .zip for both arches, latest-mac.yml and mac-build-record.json
#
# Secrets, from the environment only, never printed:
#   MACOS_CERT_P12       the Developer ID Application certificate and key, exported as .p12, base64
#   MACOS_CERT_PASSWORD  that file's password
#   NOTARY_KEY_P8        an App Store Connect team API key (the .p8 file's text)
#   NOTARY_KEY_ID        its key id
#   NOTARY_ISSUER_ID     its issuer id
# Settings:
#   MAC_TEAM_ID          the Apple team the certificate must belong to
#   REHEARSAL=1          sign ad hoc and skip Apple; needs no secret
#
# The game catalog's signing key is not used here and must never be added to CI.
set -euo pipefail
umask 077

fail() { echo "::error::sign-mac-ci: $*" >&2; exit 1; }
[ $# -eq 2 ] || fail "usage: sign-mac-ci.sh <in> <out>"
IN="$(cd "$1" && pwd)"
mkdir -p "$2"
OUT="$(cd "$2" && pwd)"
REHEARSAL="${REHEARSAL:-}"

if [ -z "$REHEARSAL" ]; then
  MISSING=""
  for name in MACOS_CERT_P12 MACOS_CERT_PASSWORD NOTARY_KEY_P8 NOTARY_KEY_ID NOTARY_ISSUER_ID MAC_TEAM_ID; do
    [ -n "${!name:-}" ] || MISSING="$MISSING $name"
  done
  [ -z "$MISSING" ] || fail "not set:$MISSING. See apps/desktop/MAC-SIGNING.md."
fi

WORK="$(mktemp -d)"
KEYCHAIN="$WORK/signing.keychain-db"
cleanup() {
  security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

VERSION="$(/usr/bin/plutil -extract version raw -o - "$IN/build.json")"
COMMIT="$(/usr/bin/plutil -extract commit raw -o - "$IN/build.json")"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "unexpected version in build.json"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "unexpected commit in build.json"
if [ -z "$REHEARSAL" ]; then
  [ "$COMMIT" = "${GITHUB_SHA:-}" ] || fail "the build says it is from $COMMIT, not from this run's commit"
fi

# In a folder of its own, so nothing in the tar can stand where a key is written below. The apps keep normal
# permissions: under the 077 above, only the person who installed one could open it.
APPS="$WORK/apps"
mkdir "$APPS"
(umask 022; tar -xf "$IN/apps.tar" -C "$APPS")
for arch in x64 arm64; do
  APP="$APPS/$arch/Loadkit.app"
  [ -d "$APP" ] && [ ! -L "$APP" ] && [ ! -L "$APPS/$arch" ] || fail "apps.tar holds no $arch/Loadkit.app"
  GOT="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
  [ "$GOT" = "$VERSION" ] || fail "$arch is version $GOT, not $VERSION"
  # electron-builder writes this only next to a zip or dmg target; without it installed copies never update.
  grep -q '^url: https://dl\.getloadkit\.com/releases$' "$APP/Contents/Resources/app-update.yml" \
    || fail "$arch has no app-update.yml pointing at dl.getloadkit.com"
  WANT="$arch"
  if [ "$arch" = x64 ]; then WANT=x86_64; fi
  [ "$(/usr/bin/lipo -archs "$APP/Contents/MacOS/Loadkit")" = "$WANT" ] || fail "$arch/Loadkit.app is built for another arch"
done

# --- 1. The certificate, in a keychain that exists only for this run
if [ -n "$REHEARSAL" ]; then
  SIGN=(codesign --force --options runtime --preserve-metadata=entitlements --sign "-")
else
  printf '%s' "$MACOS_CERT_P12" | /usr/bin/base64 -D > "$WORK/cert.p12" || fail "MACOS_CERT_P12 is not base64"
  KEYCHAIN_PASSWORD="$(/usr/bin/openssl rand -hex 24)"
  security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
  security set-keychain-settings -lut 7200 "$KEYCHAIN"
  security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
  security import "$WORK/cert.p12" -k "$KEYCHAIN" -f pkcs12 -P "$MACOS_CERT_PASSWORD" -T /usr/bin/codesign >/dev/null \
    || fail "the certificate could not be opened: check MACOS_CERT_P12 and MACOS_CERT_PASSWORD"
  rm -f "$WORK/cert.p12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
  # codesign looks identities up through the search list; the machine is thrown away afterwards.
  security list-keychains -d user -s "$KEYCHAIN" "$HOME/Library/Keychains/login.keychain-db"
  FOUND="$(security find-identity -v -p codesigning "$KEYCHAIN" | sed -n 's/^.*) \([0-9A-F]\{40\}\) "Developer ID Application: .*(\([A-Z0-9]*\))"$/\1 \2/p' | sort -u)"
  [ "$(printf '%s\n' "$FOUND" | grep -c .)" = 1 ] || fail "MACOS_CERT_P12 must hold exactly one valid Developer ID Application certificate"
  [ "${FOUND#* }" = "$MAC_TEAM_ID" ] || fail "the certificate belongs to another Apple team than MAC_TEAM_ID"
  IDENTITY="${FOUND% *}"
  SIGN=(codesign --force --options runtime --timestamp --preserve-metadata=entitlements --keychain "$KEYCHAIN" --sign "$IDENTITY")
fi

# --- 2. Sign inside out: loose programs and libraries, then each helper app and framework, then the app. Every part
#        keeps the entitlements electron-builder gave it, so its defaults stay the only copy of them.
is_macho() { case "$(/usr/bin/file -b "$1")" in *Mach-O*) return 0 ;; *) return 1 ;; esac; }
entitlements() { codesign -d --entitlements - --xml "$1" 2>/dev/null || true; }

sign_app() {
  local app="$1" file inside name bundle info count=0
  while IFS= read -r -d '' file; do
    inside="${file#"$app"/}"
    name="$(basename "$file")"
    # A bundle's own program is signed with its bundle, below.
    case "$inside" in
      Contents/MacOS/*|*.app/Contents/MacOS/*) continue ;;
      *"$name.framework/Versions/"?"/$name") continue ;;
    esac
    if is_macho "$file"; then "${SIGN[@]}" "$file"; fi
  done < <(find "$app/Contents" -type f -print0)
  while IFS= read -r -d '' bundle; do
    "${SIGN[@]}" "$bundle"
  done < <(find "$app/Contents" -depth -type d \( -name '*.app' -o -name '*.framework' -o -name '*.xpc' \) -print0)
  "${SIGN[@]}" "$app"
  codesign --verify --strict --deep "$app"

  # --deep accepts a part that still has the build's ad-hoc signature, and Apple doesn't: look at every program inside.
  while IFS= read -r -d '' file; do
    is_macho "$file" || continue
    count=$((count + 1))
    info="$(codesign -dvv "$file" 2>&1)" || fail "not signed: ${file#"$app"/}"
    case "$info" in *"runtime"*) ;; *) fail "no hardened runtime: ${file#"$app"/}" ;; esac
    if [ -z "$REHEARSAL" ]; then
      case "$info" in *"TeamIdentifier=$MAC_TEAM_ID"*) ;; *) fail "not signed by $MAC_TEAM_ID: ${file#"$app"/}" ;; esac
    fi
  done < <(find "$app/Contents" -type f -print0)

  # Without allow-jit, Electron's V8 dies at launch under the hardened runtime.
  while IFS= read -r -d '' bundle; do
    case "$(entitlements "$bundle")" in *com.apple.security.cs.allow-jit*) ;; *) fail "no allow-jit entitlement: ${bundle#"$APPS"/}" ;; esac
  done < <(find "$app" -type d -name '*.app' -print0)
  case "$(entitlements "$app")" in *get-task-allow*) fail "the app allows debuggers to attach (get-task-allow): Apple would refuse it" ;; esac
  echo "    $count programs inside, all signed"
}
for arch in x64 arm64; do
  echo "==> Signing Loadkit $VERSION ($arch)"
  sign_app "$APPS/$arch/Loadkit.app"
done

# --- 3. Apple's check of both apps, then the ticket on each so it opens offline
notarize() {
  local file="$1" id status
  xcrun notarytool submit "$file" --key "$WORK/notary.p8" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER_ID" \
    --wait --timeout 45m --output-format plist > "$WORK/notary.plist" || true
  # notarytool can exit non-zero for a refusal too, so its answer decides, not its exit code.
  id="$(/usr/bin/plutil -extract id raw -o - "$WORK/notary.plist" 2>/dev/null)" \
    && status="$(/usr/bin/plutil -extract status raw -o - "$WORK/notary.plist" 2>/dev/null)" \
    || { cat "$WORK/notary.plist"; fail "Apple's notary service gave no answer: check the NOTARY_ secrets"; }
  if [ "$status" != "Accepted" ]; then
    xcrun notarytool log "$id" --key "$WORK/notary.p8" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER_ID" || true
    fail "Apple did not accept $(basename "$file"): $status"
  fi
}
if [ -z "$REHEARSAL" ]; then
  printf '%s\n' "$NOTARY_KEY_P8" > "$WORK/notary.p8"
  echo "==> Apple is checking the apps"
  ditto -c -k --keepParent "$APPS" "$WORK/apps.zip"
  notarize "$WORK/apps.zip"
  # Outside the 077 above: the ticket is a file in the app that every user of the Mac must be able to read.
  for arch in x64 arm64; do (umask 022; xcrun stapler staple "$APPS/$arch/Loadkit.app"); done
fi

# --- 4. For each arch: the zip installed copies update from, and the disk image people download
make_dmg() {
  local try
  # hdiutil sometimes answers "Resource busy" on a CI machine.
  for try in 1 2 3; do
    hdiutil create -quiet -volname "Loadkit $VERSION" -srcfolder "$1" -ov -format UDZO "$2" && return 0
    sleep 5
  done
  fail "could not make $(basename "$2")"
}
for arch in x64 arm64; do
  APP="$APPS/$arch/Loadkit.app"
  BASE="$OUT/Loadkit-$VERSION-$arch"
  rm -f "$BASE.dmg" "$BASE.zip"
  HIDDEN="$(find "$APP" ! -type l ! -perm -o+r)"
  [ -z "$HIDDEN" ] || fail "other users of the Mac could not open the app: $HIDDEN"
  ditto -c -k --sequesterRsrc --keepParent "$APP" "$BASE.zip"
  mkdir "$WORK/image-$arch"
  ditto "$APP" "$WORK/image-$arch/Loadkit.app"
  ln -s /Applications "$WORK/image-$arch/Applications"
  make_dmg "$WORK/image-$arch" "$BASE.dmg"
  if [ -z "$REHEARSAL" ]; then
    codesign --force --timestamp --keychain "$KEYCHAIN" --sign "$IDENTITY" "$BASE.dmg"
    echo "==> Apple is checking $(basename "$BASE.dmg")"
    notarize "$BASE.dmg"
    xcrun stapler staple "$BASE.dmg"
    # What a customer's Mac will say.
    xcrun stapler validate "$APP"
    xcrun stapler validate "$BASE.dmg"
    spctl --assess --type execute --verbose=2 "$APP"
    spctl --assess --type open --context context:primary-signature --verbose=2 "$BASE.dmg"
  fi
done

# --- 5. The update feed, in the shape electron-builder writes, and a record of what was built from which commit
OUT="$OUT" VERSION="$VERSION" COMMIT="$COMMIT" REHEARSAL="$REHEARSAL" node <<'JS'
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { OUT, VERSION, COMMIT, REHEARSAL } = process.env;
const files = ["x64.zip", "arm64.zip", "x64.dmg", "arm64.dmg"].map((end) => {
  const name = `Loadkit-${VERSION}-${end}`;
  const bytes = readFileSync(join(OUT, name));
  const hash = (kind, as) => createHash(kind).update(bytes).digest(as);
  return { name, size: bytes.length, sha512: hash("sha512", "base64"), sha256: hash("sha256", "hex") };
});
const now = new Date().toISOString();
writeFileSync(
  join(OUT, "latest-mac.yml"),
  [
    `version: ${VERSION}`,
    "files:",
    ...files.flatMap((f) => [`  - url: ${f.name}`, `    sha512: ${f.sha512}`, `    size: ${f.size}`]),
    `path: ${files[0].name}`,
    `sha512: ${files[0].sha512}`,
    `releaseDate: '${now}'`,
    "",
  ].join("\n"),
);
const record = {
  version: VERSION,
  gitSha: COMMIT,
  builtAt: now,
  signed: !REHEARSAL,
  files: Object.fromEntries(files.map((f) => [f.name, f.sha256])),
};
writeFileSync(join(OUT, "mac-build-record.json"), `${JSON.stringify(record, null, 2)}\n`);
JS
chmod 644 "$OUT"/*
echo "==> Done: Loadkit $VERSION for x64 and arm64"
