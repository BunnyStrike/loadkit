# LoadKit

LoadKit is a free game launcher for PC, Steam Deck and Steam Machine, with recipes that set games
up for you. This repository holds everything that runs on your machine. It is free software under
the GNU General Public License v3.0 or later (see [LICENSE](LICENSE)).

## What's here

| Path | What it is |
| --- | --- |
| `apps/desktop` | The desktop app (Electron + React). Builds the AppImage and the macOS app. |
| `crates/engine` | The Rust engine. Empty for now; controller input arrives first. |
| `packages/catalog` | The catalog and recipe format: codecs, signature checks, the local cache. |
| `packages/log` | Logging and scrubbing shared by the app. |
| `packages/ui` | Shared React UI pieces. |
| `bench/rigbench` | The benchmark runner (Go). |
| `bench/superbench` | The Godot scene the benchmark runner drives. |
| `config` | Public catalog trust config (public keys only). |

The hosted services (catalog API, admin, downloads, billing, release signing and the benchmark
leaderboard) are not in this repository. The app talks to them over their public APIs; snapshots of
the contracts it relies on live in `apps/desktop/contracts`.

## Build and test

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm --filter @novalite/loadkit-desktop run pack   # Linux AppImage
cargo test --workspace                             # engine
make -C bench/rigbench test-go                     # benchmark runner
```

Electron is pinned to one exact version in `apps/desktop/package.json`, and every package gets its
own `node_modules` (no hoisting), so a dev run uses the same Electron a release ships.

## History

This repository was split out of a private monorepo with its history kept, so older commit messages
mention paths and services from there.
