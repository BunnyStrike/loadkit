#!/usr/bin/env bash
# Build rigbench with its git commit stamped into version.Commit, so every
# bundle this binary seals records exactly which build produced it (base+commit,
# e.g. "0.1.0+ab12cd"). A bare `go build` leaves the commit empty (honest: a dev
# build of the base). Usage: scripts/build.sh [-o outpath] [go build args...]
set -euo pipefail
cd "$(dirname "$0")/.."
commit=$(git rev-parse --short HEAD 2>/dev/null || echo "")
out="rigbench"
if [ "${1:-}" = "-o" ]; then out="$2"; shift 2; fi
go build -ldflags "-X github.com/bunnystrike/rigbench/internal/version.Commit=${commit}" -o "$out" "$@" ./cmd/rigbench
echo "built $out ($(./"$out" version 2>/dev/null || echo "rigbench"))"
