# Contracts with the hosted services

The hosted services are closed source, so the app's tests check against these snapshots instead of
the servers' code:

- `ingest.json`: the tip kinds and limits the API accepts.
- `privacy-copy.json`: what the website says a tip sends and never sends.
- `device-suite-run-summary.ts`: the schema the API checks a device-suite run against.

When a server changes one of these, it updates the snapshot here in the same release.
