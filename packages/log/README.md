# @novalite/log

Structured events for every app: `log.info/warn/error`, `breadcrumb()`, `track()`, `softFail()`,
`captureError()`. Every event is a JSON line on stdout; warn/error/track also ship to insights,
where they are grouped by fingerprint and turned into nova-pm tickets. The former
`@novalite/insights` (pull-model business snapshots) lives under `src/insights` and is re-exported.

`softFail(scope, fn, fallback)` is the ONLY sanctioned way to swallow an error in fleet code. It
returns the fallback and emits a warn carrying the error and the request's breadcrumbs, so an
outage is loud for the operator while staying soft for the reader. It does not decide whether the
fallback gets persisted — "never write what you did not learn" still belongs to the caller.
**It always returns a Promise**, even when `fn` is synchronous — `await` it, or the caller gets a
Promise where it expected the value.

The pull-model half (`src/insights`, formerly `@novalite/insights`):

- `types.ts` — the `InsightsSnapshot` wire contract (aggregates only, no PII).
- `handler.ts` — `createInsightsHandler(provider)`: a token-guarded `GET /api/insights` each app mounts.
- `collectors/` — `fetchSnapshot` (business, pull) + ops-health checks the dashboard runs.

Source-only package (no build step). Verify:

```bash
pnpm --filter @novalite/log typecheck && pnpm --filter @novalite/log test
```

## Using it

There is no `log` object to import. Get a logger, or use the module-level helpers that
lazily resolve the default one:

```ts
import { getLogger, track, captureError, softFail, breadcrumb } from "@novalite/log";

const log = getLogger();                       // configured by instrumentation.ts, else "unconfigured"
log.info("scope", "message", { attrs: 1 });    // stdout only
log.warn("recommend.pick", "model is slow");   // stdout + shipped
log.error("checkout", "capture failed", { orderId }, err);

breadcrumb("ai.ask", { model });               // attached to the next shipped warn/error
track("signup", { plan: "pro" });              // a product signal, always shipped
captureError(err, { route: "/x" });
const picks = await softFail("recommend.pick", () => ask(), []);
```

`configureLog({ app })` sets the default logger; `createLogger(opts)` makes a standalone one
(what the tests use). `setDefaultLogger(null)` resets it — restore it in a `finally` if a test
swaps it, or the next suite inherits it.

## Scrubber

Everything that leaves the process is scrubbed: `message`, `attrs`, breadcrumb attrs, `error.message`
**and `error.stack`**. Insights re-scrubs on ingest, so a poster on an older release cannot park a
secret in the store.

- **Key names** — an attrs key matching `/token|secret|password|passwd|authorization|cookie|session|api[_-]?key|email/i`
  has its value replaced with `[redacted]`, whatever the value is.
- **Value shapes** — a string whose WHOLE value looks like one of these is redacted; the same shapes
  are also replaced where they appear inside prose (a message, a stack):
  email address · JWT (`xxx.yyy.zzz`) · Stripe-shaped `sk_`/`rk_`/`pk_`/`whsec_` · `Bearer <token>` ·
  Cloudflare `cfat_` / Resend `re_`.
- **Caps** — object depth 6 (deeper is `"[depth]"`), 50 array items, 2 KB per string
  (`…[truncated]`), and 8 KB of serialized attrs total — past that the whole attrs object becomes
  `{ _truncated: true, preview }`.

Scrubbing a stack does not move a fingerprint: a frame line survives byte-for-byte, so `topFrame`
and therefore the grouping are unchanged (pinned by a test in `fingerprint.test.ts`).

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

`register()` installs process-level `uncaughtException` / `unhandledRejection` / `beforeExit`
handlers (once — it is idempotent via a global symbol). Next already has its own handlers for these,
so under Next this is belt-and-braces rather than the primary path; it matters for scripts, crons
and desktop processes that call `createInstrumentation(...).register()` directly.

Route handlers that want per-request breadcrumbs wrap themselves: `export const POST = withLog(async (req) => …)`.
Env: `INSIGHTS_URL` (`http://novalite-insights:3000` on the box) and `INSIGHTS_TOKEN`. Unset = stdout only.
`NOVALITE_ENV`, `NOVALITE_RELEASE`, `NOVALITE_APP` are stamped by `pnpm ship`.
