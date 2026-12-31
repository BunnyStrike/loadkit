# Releasing LoadKit

A release is one Linux AppImage and the Mac `.dmg` and `.zip` files, all built from the same commit on `main`.

> **Not used for a release yet (LOAD-172, LOAD-173).** "Sign Mac release" needs the maintainer's
> [one-time setup](MAC-SIGNING.md#maintainer-setup-once), and its first approved run is its first test with real keys. The
> publish command below has only run against a test bucket in memory, so its first real use starts with `--dry-run`.

## Build

1. Refresh the bundled offline catalog, read the diff and commit it:
   `pnpm --filter @novalite/loadkit-desktop run refresh-seed`. The app shows this list when the live catalog can't be
   reached. It isn't part of the build, so a network problem can't end up in a release.
2. Merge the version bump in `apps/desktop/package.json` to `main`. Don't merge anything else until both builds have
   started, or they will come from different commits.
3. **Actions > Build Linux release > Run workflow**. It runs the tests, builds the AppImage and keeps
   `loadkit-linux-release` on the run for 14 days: the AppImage, `latest-linux.yml` and `linux-build-record.json`.
4. **Actions > Sign Mac release > Run workflow**, then approve the run when it waits. It keeps `loadkit-mac-signed` for 3
   days: the `.dmg` and `.zip` files, `latest-mac.yml` and `mac-build-record.json`. More: [MAC-SIGNING.md](MAC-SIGNING.md).

Neither workflow publishes anything. The Linux one uses no secret, and the Mac one gets its keys only after that approval.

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

How to run the suite and read its report: [RUNBOOK.md](RUNBOOK.md#controller-suite).

## Publish

`release:publish` uploads the folder you checked. It never builds, bumps or signs. Set these in your shell, from wherever
you keep secrets, and never in a file in this repository: `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
`LOADKIT_RELEASE_BUCKET` and `LOADKIT_DEVICE_SUITE_TOKEN`.

```sh
pnpm --filter @novalite/loadkit-desktop run release:publish <folder> --commit <full commit> --dry-run
```

The dry run makes every check and uploads nothing. Run it again without `--dry-run` to publish. It refuses unless:

- the folder passes the check above,
- the controller suite passed this exact AppImage, or the run was accepted with a written reason,
- Apple's tools report both `.dmg` files as notarized (this part needs a Mac), and
- the version is newer than the published one.

It uploads the versioned files first, then the update feeds, then the fixed download names the website links to, and
looks at the live address between steps. If it stops early, run the same command with `--force` and the same folder:

- before the feeds go up, everyone still gets the previous release;
- after that, installed copies start to update, and the website's downloads may be old or mixed until you finish.

`--force` skips no other check and never replaces a published file with a different one. If you had to build again,
release a new version.

- `--linux-only` publishes the AppImage alone. The Mac files can follow from the same folder, without `--linux-only` and
  with `--force`. Keep the AppImage: a rebuilt one is refused.
- `--site <file>` writes the new version and hashes into the download page's `releases.ts`. It needs the Mac files too. That page isn't in this
  repository; deploy it afterwards.

Published versioned files stay up. An installed copy only moves to a newer version, so the way back from a bad release
is a new version with the fix.

## What stays out of this repository

It is public. Upload credentials, hosting configuration and the game catalog's signing key never go in it, and the
catalog key never goes in CI either.
