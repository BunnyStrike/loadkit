<p align="center">
  <img src="apps/desktop/brand/loadkit-lockup.svg" alt="LoadKit" width="320">
</p>

<p align="center">
  <strong>Every game you own, ready on the couch.</strong><br>
  A free, open-source game launcher for Steam Machines, Steam Decks and living-room PCs.
</p>

<p align="center">
  <a href="https://getloadkit.com">Website</a> ·
  <a href="https://getloadkit.com/#download">Download</a> ·
  <a href="https://getloadkit.com/changelog/">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

> **Beta.** LoadKit works day to day on Linux and macOS, but controller handling on the Steam
> Machine still has known bugs, and some features have only been tested on one machine. Expect rough
> edges, and please [report what you hit](https://github.com/BunnyStrike/loadkit/issues/new/choose).

## What it does

- **One library:** Steam, Epic and GOG games in one controller-friendly grid. Epic and GOG games
  install and run with LoadKit's own runner, it adopts existing Heroic installs, and you can add any
  other game by pointing at its executable.
- **Fixes before you play:** LoadKit applies tested fixes, patches and mods (recipes) when you
  launch. Every recipe lists the files it will change first, and undo puts the originals back.
- **Press Play benchmarks:** a repeatable benchmark on your own machine, with a plain verdict.
- **Also on the couch:** one-click Flatpaks and AppImages, any app or stream as a Steam shortcut
  with artwork, a streaming kiosk for Game Mode, and sign-in by scanning a code with your phone.

LoadKit sends an anonymous daily usage report, which you can turn off on first launch or in
Settings. The [privacy page](https://getloadkit.com/privacy/) lists exactly what it sends.

## Install

Download from [getloadkit.com](https://getloadkit.com/#download):

| Platform | Build | Status |
| --- | --- | --- |
| SteamOS, Bazzite and other x86-64 Linux | AppImage (updates itself) | Available |
| macOS 13 or later | Apple silicon and Intel `.dmg`, signed and notarized | Available |
| Windows | | In development |

On a Steam Deck or Steam Machine: switch to Desktop Mode, download the AppImage, open it once, then
add it to Steam as a non-Steam game to launch it from Game Mode. On other distros, run
`chmod +x Loadkit-x86_64.AppImage` first.

## Build from source

You need:

- [Node.js](https://nodejs.org/) 24 (see `.nvmrc`) and [pnpm](https://pnpm.io/) 10
  (`corepack enable` sets up the version pinned in `package.json`)
- [Rust](https://rustup.rs/) (stable) for the engine
- [Go](https://go.dev/) 1.25 for the benchmark runner
- Linux or macOS. Windows builds are not supported yet.

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm --filter @novalite/loadkit-desktop run dev    # run the app in development
pnpm --filter @novalite/loadkit-desktop run pack   # build a Linux AppImage
cargo test --workspace                             # engine
make -C bench/rigbench test-go                     # benchmark runner
```

On Linux, controllers can be read by the engine instead of by the app itself. It is off until it has
been tested on a Steam Machine. Turn it on with `LOADKIT_ENGINE_INPUT=1`, or with an empty file called
`engine-input` in LoadKit's data folder. The engine can then also decide when a game or Steam's menu has
the controller: add `LOADKIT_ENGINE_HANDOFF=1`, or an empty file called `engine-handoff`. A dev run needs
`cargo build` first. To help with a controller bug,
[record a session](crates/engine/tests/replays/README.md).

Electron is pinned to one exact version in `apps/desktop/package.json`, and every package gets its
own `node_modules` (no hoisting), so a dev run uses the same Electron a release ships. Builds from
source are unsigned; official releases are signed by the project.

## What's here

| Path | What it is |
| --- | --- |
| `apps/desktop` | The desktop app (Electron + React). Builds the AppImage and the macOS app. |
| `crates/engine` | The Rust engine. Reads controllers and hands them to games and back on Linux, off by default for now. |
| `packages/catalog` | The catalog and recipe format: codecs, signature checks, the local cache. |
| `packages/log` | Logging and scrubbing shared by the app. |
| `packages/ui` | Shared React UI pieces. |
| `bench/rigbench` | The benchmark runner (Go). |
| `bench/superbench` | The Godot scene the benchmark runner drives. |
| `config` | Public catalog trust config (public keys only). |

The hosted services (catalog API, admin, downloads, accounts, release signing and the benchmark
leaderboard) are not in this repository. The app talks to them over their public APIs; snapshots of
the contracts it relies on live in `apps/desktop/contracts`. Package names such as
`@novalite/loadkit-desktop` and `@rig/catalog` are kept from the project's earlier home because the
app's data folder is derived from them.

## Test your own games on a Deck or Steam Machine

If you make games, Developer mode can take builds from your computer, keep separate tracks (dev,
beta, demo) and play them from the library. A script or an AI agent can do the same. See
[Push your own games](apps/desktop/PUSH-GAMES.md).

## Contributing

Bug reports, game fixes and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
For a fix that worked for a game, or a game that's broken with no fix, the quickest route is
[Send a tip](https://getloadkit.com/tip/). Security problems go through [SECURITY.md](SECURITY.md),
not public issues.

## License

LoadKit is free software under the [GNU General Public License v3.0 or later](LICENSE). Anyone may
use, study, share and change it, including for commercial work, as long as what they distribute
stays under the same license.

This repository was split out of a private monorepo with its history kept, so older commit messages
and some code comments mention paths, services and ticket numbers from there.
