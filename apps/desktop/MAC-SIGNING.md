# Signing the Mac app on GitHub

**Actions > Sign Mac release > Run workflow** builds the Mac app from `main`, signs it with the project's Developer ID,
has Apple notarize it, and keeps the result on the run. It doesn't publish a release, but the result isn't private
either: on a public repository, anyone signed in to GitHub can download it from the run until it expires after 3 days.

1. **Build (no keys)** installs the packages, runs the tests and builds both Mac versions, with no secret in reach.
2. GitHub then waits for the maintainer to approve the run.
3. **Sign and notarize** gets the keys. It runs only `scripts/sign-mac-ci.sh` and Apple's tools, on a machine that is
   thrown away.

The result is one artifact, `loadkit-mac-signed`: the `.dmg` and `.zip` for Apple silicon and Intel, `latest-mac.yml`,
and `mac-build-record.json`, which names the commit and the sha256 of every file.

## Why pull requests can't reach the keys

This repository is public, so anyone can open a pull request.

- The signing workflow has one trigger, by hand, which needs write access here. It has no push or pull request trigger.
- The keys belong to the `mac-release` environment, not to the repository. GitHub hands them only to a run on `main`
  that the maintainer has approved. A pull request from a fork gets no secrets at all.
- Pull requests that touch this path get **Mac release rehearsal** instead: the same scripts with ad-hoc signatures, no
  secret and nothing uploaded.
- `scripts/mac-release-workflow.test.ts` fails if another workflow starts using a secret or an environment, or if a
  package manager appears in the sign job.

Approve a run only when you started it and the commit is one you know: whatever is on `main` at that point, and whatever
its lockfile installs, is what gets signed.

## Maintainer setup, once

About five minutes once you have the two files from step 2. It costs nothing: GitHub's Mac machines, environments and
approvals are free for public repositories. Every secret goes from your Mac straight into GitHub.

Run the commands inside your clone of this repository. They ask GitHub for its current name, so they work for whichever
account or organisation it belongs to. If you plan to move it, move it first, so there are no keys to check afterwards.

**1. Make the environment** that holds the keys and waits for you.

```sh
R="$(gh repo view --json nameWithOwner --jq .nameWithOwner)" && echo "$R"
ME="$(gh api user --jq .id)"
gh api -X PUT "repos/$R/environments/mac-release" --input - <<JSON
{"reviewers": [{"type": "User", "id": $ME}],
 "prevent_self_review": false,
 "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X POST "repos/$R/environments/mac-release/deployment-branch-policies" -f name=main -f type=branch
```

The first line prints the repository's name. If it prints nothing or another repository, stop there.

Check it under **Settings > Environments > mac-release**: you are the required reviewer, and `main` is the only branch.

**2. Have the certificate and the Apple key ready.** They are the same two for every Mac app of the team, so skip this
if you just made them for another app and still have the files.

- **Certificate:** Keychain Access > **login** > **My Certificates** > right-click **Developer ID Application** >
  **Export**, as `signing.p12` on the Desktop, with a long password.
- **Apple key:** App Store Connect > **Users and Access** > **Integrations** > **App Store Connect API** > **Team
  Keys** > **+**, access **Developer**. Download it (Apple offers the file once). The page shows its key id and the
  issuer id.

**3. Save them to the environment.** The three commands without a file ask for the value: the certificate's password,
the key id and the issuer id. Replace the X's with the key id.

```sh
R="$(gh repo view --json nameWithOwner --jq .nameWithOwner)" && echo "$R"
base64 -i ~/Desktop/signing.p12 | gh secret set MACOS_CERT_P12 --env mac-release -R "$R"
gh secret set MACOS_CERT_PASSWORD --env mac-release -R "$R"
gh secret set NOTARY_KEY_P8 --env mac-release -R "$R" < ~/Downloads/AuthKey_XXXXXXXXXX.p8
gh secret set NOTARY_KEY_ID --env mac-release -R "$R"
gh secret set NOTARY_ISSUER_ID --env mac-release -R "$R"
```

Keep `--env mac-release` on every line: without it, the secret would belong to the whole repository.

**4. Delete the two files**, once no other app needs them.

**5. Try it:** **Actions > Sign Mac release > Run workflow**, approve it when it waits, then open the `.dmg` from the
artifact.

The game catalog's signing key is not part of this. It never goes to GitHub.

The `.dmg` opens as a plain window with the app and an Applications link. `pack:mac` makes the one with a background
picture; making that here would mean running npm packages next to the keys.

## Publishing

Publishing stays a separate step with its own gate. A release goes out only after the controller suite passed the Linux
AppImage on a Steam Machine, and the Mac build must come from the same commit as that AppImage. Until the release's
AppImage is built from this repository too (LOAD-172), use the signed Mac build to test, not to publish.
`mac-build-record.json` holds the commit, so the release tooling can check it then.

`pnpm --filter @novalite/loadkit-desktop pack:mac` still builds and signs on a Mac that has the certificate.
