#!/usr/bin/env bash
# Build a Linux AppImage of loadkit-desktop via Docker (reliable from a macOS dev host —
# no native Linux cross-build). Produces apps/loadkit-desktop/release/Loadkit-*.AppImage.
# Run from anywhere: `pnpm --filter @novalite/loadkit-desktop pack:linux`.
set -euo pipefail

# Repo root = two levels up from this script (apps/loadkit-desktop/scripts).
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
APP_DIR="$ROOT/apps/loadkit-desktop"
IMAGE="loadkit-appimage:build"

echo "▸ building AppImage image (context = repo root)…"
docker build -f "$APP_DIR/Dockerfile.appimage" -t "$IMAGE" "$ROOT"

echo "▸ extracting release/ from the built image…"
cid="$(docker create "$IMAGE")"
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
rm -rf "$APP_DIR/release"
docker cp "$cid:/repo/apps/loadkit-desktop/release" "$APP_DIR/release"

echo "▸ verifying the packaged Electron matches package.json…"
node "$APP_DIR/scripts/assert-packaged-electron.mjs" "$APP_DIR/release/linux-unpacked"

echo "▸ done:"
ls -lh "$APP_DIR/release/"*.AppImage
