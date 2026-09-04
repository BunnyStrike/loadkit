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

## Wiring an app

`apps/<app>/instrumentation.ts` (Next runs `register` once per server start and `onRequestError` on
every 5xx or server-component throw):

```ts
import type { Instrumentation } from "next";
let inst: ReturnType<typeof import("@novalite/log").createInstrumentation> | null = null;
async function load() {
  if (!inst) inst = (await import("@novalite/log")).createInstrumentation({ app: process.env.NOVALITE_APP ?? "<app>" });
  return inst;
}
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await load()).register();
}
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  await (await load()).onRequestError(err, request, context);
};
```

Route handlers that want per-request breadcrumbs wrap themselves: `export const POST = withLog(async (req) => …)`.
Env: `INSIGHTS_URL` (`http://novalite-insights:3000` on the box) and `INSIGHTS_TOKEN`. Unset = stdout only.
`NOVALITE_ENV`, `NOVALITE_RELEASE`, `NOVALITE_APP` are stamped by `pnpm ship`.
