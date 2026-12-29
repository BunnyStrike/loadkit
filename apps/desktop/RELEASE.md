# Releasing LoadKit

A release is one Linux AppImage and the Mac `.dmg` and `.zip` files, all built from the same commit on `main`.

> **Not finished (LOAD-172, LOAD-173).** Linux files can be built here now. Signed Mac files need the "Sign Mac release"
> workflow from LOAD-173. The publish step and the operator runbook have not moved into this repository yet, so
> publishing still runs from the maintainer's private tooling.

## Build

1. Merge the version bump in `apps/desktop/package.json` to `main`. Don't merge anything else until both builds have
   started, or they will come from different commits.
2. **Actions > Build Linux release > Run workflow**. It runs the tests, builds the AppImage and keeps
   `loadkit-linux-release` on the run for 14 days: the AppImage, `latest-linux.yml` and `linux-build-record.json`.
3. **Actions > Sign Mac release > Run workflow**, once LOAD-173 has landed. Its files stay for 3 days.

Neither workflow publishes anything, and the Linux one uses no secret.

Download both results as soon as they are ready and keep them until the release is out. The device check below can take
longer than the 3 days, and a new Mac build would come from a newer commit.

## Check

Download by run id, from the two runs you started yourself, into one empty folder:

```sh
gh run download <linux run id> -n loadkit-linux-release -D <folder>
gh run download <mac run id> -n loadkit-mac-signed -D <folder>
```

Never leave the run id out. Pull requests run workflows in this public repository too, and a hostile one could upload
an artifact with the same name. Then run this from `apps/desktop`, with the commit both run pages show:

```sh
node scripts/release-files.mjs verify <folder> --commit <full commit>
```

It fails unless both builds have the same version and come from that commit, every file matches its record and its update
feed, the Mac build is signed, and nothing from another version is in the folder. Add `--linux-only` to check the Linux
files alone. It catches mix-ups and broken downloads. The records aren't signed, so it can't prove who built the files:
that rests on downloading from your own runs.

## Before publishing

- The controller suite passed on a Steam Machine with this exact AppImage:
  `pnpm --filter @novalite/loadkit-desktop run device-suite --device <alias> --appimage <path>`. If the machine can't be
  reached, the release waits. It does not count as passed.
- The signed Mac app opens from its `.dmg`.
- The maintainer approves the release.

## What stays out of this repository

It is public. Upload credentials, hosting configuration and the game catalog's signing key never go in it, and the
catalog key never goes in CI either.
