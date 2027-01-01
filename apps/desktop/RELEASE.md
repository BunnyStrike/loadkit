# Releasing LoadKit

A release is one Linux AppImage and the Mac `.dmg` and `.zip` files, all built from the same commit on `main`.

> **Not used for a release yet (LOAD-172, LOAD-173).** "Sign Mac release" needs the maintainer's
> [one-time setup](MAC-SIGNING.md#maintainer-setup-once), and its first approved run is its first test with real keys. The
> publish, promote and rollback commands below have only run against a test bucket in memory, so their first real use starts with `--dry-run`.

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
- The signed Mac app passes the [Mac check](#mac-check), done by hand on an Apple Silicon Mac. The controller suite only
  runs on SteamOS.
- The maintainer approves the release.

How to run the suite and read its report: [RUNBOOK.md](RUNBOOK.md#controller-suite).

## Mac check

About 10 minutes, with the signed `.dmg` from the release folder and a controller. If a step fails, the release waits.
Write the version, the macOS version and the result on the release ticket.

1. **Install:** open the `.dmg`, drag LoadKit to Applications and start it. macOS shows no "unidentified developer" or
   "damaged" warning.
2. **Version and login:** Settings shows the new version. You are still signed in, and your library and artwork load.
3. **Controller:** connect it, then reach the library, a game page, Settings and back without touching the mouse or keyboard.
   Turn the controller off and on again: it still works.
4. **Launch:** start one Steam game and, if you have one installed through LoadKit, one GOG game. Each opens and takes
   controller input. Quit the game: LoadKit comes back, and the controller works in it.
5. **Quit:** quit LoadKit. It is gone from the Dock and from Activity Monitor. Start it once more.

After publishing to beta, and before promoting:

6. **Update:** on a Mac with the previous version and **Settings > Beta features** on, let LoadKit download the update and
   press "Restart to update". It opens as the new version, still signed in. 0.1.58 and older can't do this step, because they
   never read the beta channel.

## Publish to beta

Every release goes to the beta channel first. It reaches people who turned on **Settings > Beta features**. Everyone else,
and the website's downloads, stay on the stable version.

The first version with channels is an exception: 0.1.58 and older always read stable, even with that switch on. Install that
one by hand on the test devices, or nobody will have tried it before its first share of stable.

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
- the version is newer than what both channels offer.

It uploads the versioned files first, then the beta feeds, and looks at the live address between steps. If it stops early,
run the same command with `--force` and the same folder. Until the beta feeds are up, nobody gets the new version, and until
the command finishes, the build can't be promoted.

`--force` skips no other check and never replaces a published file with a different one. If you had to build again,
release a new version.

`--linux-only` publishes the AppImage alone. The Mac files can follow from the same folder, without `--linux-only` and
with `--force`. Keep the AppImage: a rebuilt one is refused.

## Promote to stable

**For v1:** it stays in beta for at least 2 weeks with no crash and no stuck-controller report. The 2 weeks start when the
beta build is published. If a crash or a stuck controller needs a fix, they start again with the build that has the fix.

When the build has held up in beta and the maintainer agrees, give it to a share of installs, then to everyone:

```sh
pnpm --filter @novalite/loadkit-desktop run release:promote <version> --share 10
pnpm --filter @novalite/loadkit-desktop run release:promote <version> --share 50
pnpm --filter @novalite/loadkit-desktop run release:promote <version> --share 100 --site <file>
```

It uses the same environment settings, takes `--dry-run`, and doesn't need a Mac or the release folder: stable gets the
files beta already has. Each time it asks again whether the controller suite passed this AppImage. If it stops early, run it again.

- The first share is 1 to 99, never everyone at once. How long to wait between steps is the maintainer's call.
- Each install has a fixed place in the queue, so whoever got the build at 10% is still in at 50%. The same installs go
  first every time.
- `--share 0` pauses, also after 100%. Nobody else gets the build, and installs that have it keep it. It checks nothing about
  the build, so it works when the build is bad or the gate is down. Go on with a share from 1 to 99. After 100% it stops
  updates only: the website keeps offering the build to new visitors until another version reaches 100%, or you roll back.
- Stable offers one version at a time. While a new one is out for a share or paused, installs outside that share get no update
  at all, not even the previous version. Don't leave a build paused for long.
- Finish the 100% step before you promote the next version. If it broke off, the website's downloads can be mixed.
- `--share 100` also moves the website's fixed download names. Until then, new downloads are the previous version.
- `--site <file>` writes the new version and hashes into the download page's `releases.ts`. That page isn't in this
  repository; deploy it afterwards.
- `--platform linux` or `--platform mac` promotes one system, for a release whose Mac files came later.

Published versioned files stay up.

## Roll back

Pause a build you have doubts about. When you know it is bad, and the maintainer agrees, take it back:

```sh
pnpm --filter @novalite/loadkit-desktop run release:rollback <bad version> --dry-run
pnpm --filter @novalite/loadkit-desktop run release:rollback <bad version> --site <file>
```

- Stable goes back to the last build everyone had. `release:promote` keeps a list of those, so the way back from the first
  version with channels is 0.1.58, and you can go back more than one build. A paused build is never one to go back to.
- Beta goes back to the same build, unless it already offers a newer one. A build that only reached beta is replaced there by
  what stable offers.
- The website's downloads go back too, if they had the bad build.
- It also works for a version no channel offers any more, because installs can still have it.
- Installs of the bad version download the good one at their next start, and have it after they quit or press "Restart to
  update". Nothing else is downgraded, so test builds and newer betas stay.
- The bad version can't be published or promoted again. Release the fix under a new number. While the fix is out for a share,
  installs still on the bad version get it at once, unless you pause it.

If it stops early, run it again. It doesn't ask the controller suite gate, and `LOADKIT_DEVICE_SUITE_TOKEN` can be missing.
`--platform linux` or `--platform mac` takes back one system, without `--site`.

A rollback puts back the app, not its data. Before you run it, think about whether the older version can read what the newer one
wrote.

## What stays out of this repository

It is public. Upload credentials, hosting configuration and the game catalog's signing key never go in it, and the
catalog key never goes in CI either.
