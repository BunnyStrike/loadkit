# Contributing to LoadKit

Thanks for helping. LoadKit is a small project, so a clear report or a focused pull request goes a
long way.

## Ways to help

- **Report a bug:** open an issue with the bug template. Say which machine (Steam Machine, Steam
  Deck, other Linux PC, Mac), which LoadKit version (Settings shows it) and how you launched it
  (Game Mode or Desktop Mode).
- **Share a game fix:** if a fix, patch or mod made a game work, or a game is broken with no fix,
  use [Send a tip](https://getloadkit.com/tip/) on the website. Fixes are tested on real hardware and
  signed before they reach the catalog, so they are not added through pull requests here. The automated
  checks they pass first are in [recipe-checks](apps/desktop/recipe-checks/README.md).
- **Send code:** pick an open issue, or open one first for anything bigger than a small fix so we can
  agree on the approach before you spend time on it.

## Development setup

See [Build from source](README.md#build-from-source) for what to install and the commands. Before
you open a pull request, run:

```sh
pnpm typecheck
pnpm test
cargo test --workspace          # if you touched crates/
make -C bench/rigbench test-go  # if you touched bench/rigbench
```

CI runs the same checks on Linux and macOS for every pull request.

## Pull requests

- Keep each pull request to one change, with tests for new behaviour and for the bug you fixed.
- Anything the user can see should work with a controller alone: every new screen needs a sensible
  default focus and must be reachable with the D-pad.
- Don't add a dependency without saying why in the pull request.
- Say in the description what you tested and on which machine. Changes to controller handling,
  Steam integration or game launching need a test on real hardware; say if you couldn't do one.

## What lives elsewhere

The catalog service, admin, downloads, accounts, release signing and the benchmark leaderboard are
hosted services and are not in this repository. Changes the app needs from them can be raised as an
issue here.

## License of contributions

LoadKit is licensed under the GNU General Public License v3.0 or later. By sending a pull request
you agree that your contribution is licensed the same way.

## Conduct

Be kind and assume good faith. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
