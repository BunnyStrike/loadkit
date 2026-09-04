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

type Handler<Req extends Request = Request> = (req: Req, ctx?: any) => Promise<Response>;

/** The catch path must never throw over the top of the real error. Reading `req.url` can itself
 *  fail (a stubbed or proxied request, a value `new URL` refuses), so it never decides the outcome. */
export function safePath(req: { url?: string }): string {
  try {
    return new URL(req.url ?? "").pathname;
  } catch {
    return "?";
  }
}

/** Wrap a route handler: fresh breadcrumb context per request, a throw is captured (with breadcrumbs) and rethrown. The request type is generic so `NextRequest`-typed route handlers wrap without a cast under `strictFunctionTypes`, while a zero-arg handler still infers `Request`. */
export function withLog<Req extends Request = Request>(handler: Handler<Req>): Handler<Req> {
  return ((req: Req, ctx?: unknown) =>
    runWithContext({ requestId: req.headers.get("x-request-id") ?? undefined }, async () => {
      try {
        return await handler(req, ctx);
      } catch (err) {
        getLogger().captureError(err, { path: safePath(req), method: req.method });
        throw err;
      }
    })) as Handler<Req>;
}
