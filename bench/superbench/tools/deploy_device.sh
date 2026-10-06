#!/usr/bin/env bash
# Deploy the current commit to a SteamOS device: the pinned Linux export of
# superbench plus a matching rigbench build.
# Usage: tools/deploy_device.sh <ssh-alias>
# The build id is the exported commit's short sha. export.sh refuses a dirty tree.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(git -C "${ROOT}" rev-parse --show-toplevel)"
HOST="${1:?usage: tools/deploy_device.sh <ssh-alias>}"

"${ROOT}/tools/export.sh" linux
(cd "${REPO}/rigbench" && make build-linux)
SHA="$(git -C "${REPO}" rev-parse --short=7 HEAD)"

ssh "${HOST}" 'mkdir -p ~/superbench ~/superbench-run/recipes/games ~/superbench-run/ladders ~/superbench-work'
scp -q "${ROOT}/build/linux/superbench.x86_64" "${ROOT}/build/linux/superbench.cfg.template" "${HOST}:superbench/"
scp -q "${REPO}/rigbench/dist/rigbench-linux-amd64" "${HOST}:superbench-run/rigbench"
scp -q "${REPO}/rigbench/recipes/games/superbench.yaml" "${HOST}:superbench-run/recipes/games/"
scp -q "${ROOT}/tools/session-env.sh" "${HOST}:superbench-run/session-env.sh"
ssh "${HOST}" 'chmod +x ~/superbench/superbench.x86_64 ~/superbench-run/rigbench ~/superbench-run/session-env.sh && ~/superbench-run/rigbench version'
echo "deployed build ${SHA} to ${HOST}"
