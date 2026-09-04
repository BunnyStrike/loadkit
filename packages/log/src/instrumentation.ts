import { runWithContext } from "./context";
import { configureLog, getLogger, type Logger } from "./logger";

const REGISTERED = Symbol.for("novalite.log.registered");

export interface RequestErrorRequest {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
}
export interface RequestErrorContext {
  routerKind?: string;
  routePath?: string;
  routeType?: string;
  renderSource?: string;
}

function headerValue(h: string | string[] | undefined): string | undefined {
  return Array.isArray(h) ? h[0] : h;
}

export function createInstrumentation(opts: { app: string; logger?: Logger; proc?: Pick<NodeJS.Process, "on"> }) {
  const proc = opts.proc ?? process;
  const logger = opts.logger ?? configureLog({ app: opts.app });

  return {
    register(): void {
      const g = globalThis as Record<symbol, unknown>;
      if (g[REGISTERED]) return;
      g[REGISTERED] = true;
      proc.on("uncaughtException", (err: unknown) => {
        logger.captureError(err, { hook: "uncaughtException" });
        void logger.flush();
      });
      proc.on("unhandledRejection", (err: unknown) => {
        logger.captureError(err, { hook: "unhandledRejection" });
        void logger.flush();
      });
      proc.on("beforeExit", () => { void logger.flush(); });
    },
    async onRequestError(err: unknown, request: RequestErrorRequest, context: RequestErrorContext): Promise<void> {
      runWithContext({ requestId: headerValue(request.headers["x-request-id"]) }, () => {
        logger.captureError(err, {
          path: request.path,
          method: request.method,
          routePath: context.routePath,
          routeType: context.routeType,
          routerKind: context.routerKind,
        });
      });
      await logger.flush();
    },
  };
}

type Handler = (req: Request, ctx?: any) => Promise<Response>;

/**
 * Wrap a route handler: fresh breadcrumb context per request, a throw is captured (with breadcrumbs) and rethrown.
 *
 * Deviation from the brief: the brief's signature is `withLog<H extends Handler>(handler: H): H` (a
 * generic passthrough). With that signature, calling `withLog(async () => {...})` — a handler that
 * ignores its `req`/`ctx` params, as the brief's own test does — makes TS infer `H` as the literal
 * zero-arg type `() => Promise<Response>` (fewer-parameter functions are assignable to `Handler`, so
 * the `H extends Handler` constraint is satisfied by that narrower type), and the returned function then
 * type-errors when called with a `Request` argument (TS2554). Fixed by making `withLog` non-generic —
 * it always accepts and returns the fixed `Handler` shape, so the wrapped function is always callable
 * with `(req, ctx?)` regardless of how many params the caller's literal declares.
 */
export function withLog(handler: Handler): Handler {
  return (req: Request, ctx?: unknown) =>
    runWithContext({ requestId: req.headers.get("x-request-id") ?? undefined }, async () => {
      try {
        return await handler(req, ctx);
      } catch (err) {
        getLogger().captureError(err, { path: new URL(req.url).pathname, method: req.method });
        throw err;
      }
    });
}
