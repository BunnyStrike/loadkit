# Security policy

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately through GitHub:
open the **Security** tab of this repository and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and which LoadKit version and platform you used. You'll
get an answer as soon as possible, and you'll be credited in the fix's release notes unless you'd
rather not be.

## In scope

- The desktop app and everything in this repository, including how it checks the signed catalog,
  downloads and applies fixes, updates itself, and handles sign-in.
- Anything that lets a catalog entry, download or update run code or change files it shouldn't.

Problems in the hosted services (catalog, accounts, downloads) can be reported the same way.

## Supported versions

Only the latest release gets security fixes. LoadKit updates itself, so most users are on it.
