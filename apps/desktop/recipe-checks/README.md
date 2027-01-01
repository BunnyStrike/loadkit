# Recipe checks

Every recipe passes these before the catalog that carries it can be signed. Run them on a catalog file
(`.json` while writing, `.sqlite` for a release candidate):

```sh
pnpm --filter @novalite/loadkit-desktop check-recipes /full/path/to/catalog.json
```

| | Check | Fails when |
|---|---|---|
| 1 | schema | the file does not declare format version 2, or anything in it is missing, unknown or out of bounds |
| 2 | lint | placeholder text, hidden characters, no caveats, repeated or contradicting steps, future dates, or a link that is gone (404 or 410) |
| 3 | permissions | a download does not say which files it changes, an archive adds a program nobody is told about, or a program is run with no undo text |
| 4 | files | the download does not match its pinned SHA-256, is over 64 MiB, is an archive the app can't open or with no files in it, or ClamAV finds something, is missing or is out of date |
| 5 | apply-revert | the app's own apply and revert, run in a temporary folder, change a file no step names or do not put everything back: contents, folders and permissions |
| 6 | device run | always "waiting" here. It needs a Steam Machine or Deck |

Check 4 needs [ClamAV](https://www.clamav.net/) with signatures at most 14 days old: `brew install clamav`
on a Mac or the `clamav` package on Linux, then `freshclam`. Files are scanned on your computer and are not
uploaded. For an archive, the zip and every file the app would unpack from it are scanned. If check 4 fails,
checks 3 and 5 say "not run". Nothing downloaded is ever run, and installed games are not touched.

Notes do not fail a recipe. A site that refuses scripts gives "could not be confirmed": open that link yourself.

The release signer reads the report (`--json`, shape in `packages/catalog/src/recipe-check-report.ts`) and
refuses to sign unless every recipe in those exact bytes passed checks 1 to 5.
