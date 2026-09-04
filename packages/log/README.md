# @novalite/log

Structured events for every app: `log.info/warn/error`, `breadcrumb()`, `track()`, `softFail()`,
`captureError()`. Every event is a JSON line on stdout; warn/error/track also ship to insights,
where they are grouped by fingerprint and turned into nova-pm tickets. The former
`@novalite/insights` (pull-model business snapshots) lives under `src/insights` and is re-exported.

`softFail(scope, fn, fallback)` is the ONLY sanctioned way to swallow an error in fleet code. It
returns the fallback and emits a warn carrying the error and the request's breadcrumbs, so an
outage is loud for the operator while staying soft for the reader. It does not decide whether the
fallback gets persisted — "never write what you did not learn" still belongs to the caller.

- `types.ts` — the `InsightsSnapshot` wire contract (aggregates only, no PII).
- `handler.ts` — `createInsightsHandler(provider)`: a token-guarded `GET /api/insights` each app mounts.
- `collectors/` — `fetchSnapshot` (business, pull) + ops-health checks the dashboard runs.

Source-only package (no build step). Verify: `pnpm --filter @novalite/insights typecheck && test`.
