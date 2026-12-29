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

## Check

Unzip both downloads into one folder, then run this from `apps/desktop`:

```sh
node scripts/release-files.mjs verify <folder>
```

It fails unless both builds have the same version and commit, every file matches its record and its update feed, and the
Mac build is signed. Add `--linux-only` to check the Linux files alone. It catches mix-ups and broken downloads. It does
not prove who built the files, so download them from this repository's own runs.

## Before publishing

- The controller suite passed on a Steam Machine with this exact AppImage:
  `pnpm --filter @novalite/loadkit-desktop run device-suite --device <alias> --appimage <path>`. If the machine can't be
  reached, the release waits. It does not count as passed.
- The signed Mac app opens from its `.dmg`.
- The maintainer approves the release.

## What stays out of this repository

It is public. Upload credentials, hosting configuration and the game catalog's signing key never go in it, and the
catalog key never goes in CI either.
