import { currentContext, takeBreadcrumbs } from "./context";
import { type LogEnv, type LogEvent, type LogLevel, type LogSource, shouldShip, toLogError } from "./event";
import { fingerprint } from "./fingerprint";
import { scrubAttrs, scrubText } from "./scrub";
import { createTransport, type Transport } from "./transport";

export interface LoggerOpts {
  app: string;
  env?: LogEnv;
  release?: string;
  source?: LogSource;
  transport?: Transport;
  stdout?: (line: string) => void;
  now?: () => Date;
}

export interface Logger {
  readonly app: string;
  debug(scope: string, message: string, attrs?: Record<string, unknown>): LogEvent;
  info(scope: string, message: string, attrs?: Record<string, unknown>): LogEvent;
  warn(scope: string, message: string, attrs?: Record<string, unknown>, err?: unknown): LogEvent;
  error(scope: string, message: string, attrs?: Record<string, unknown>, err?: unknown): LogEvent;
  track(name: string, attrs?: Record<string, unknown>): LogEvent;
  captureError(err: unknown, attrs?: Record<string, unknown>): LogEvent;
  softFail<T>(scope: string, fn: () => T | Promise<T>, fallback: T, attrs?: Record<string, unknown>): Promise<T>;
  flush(): Promise<void>;
}

export function envFromProcess(): { env: LogEnv; release?: string; app?: string; url?: string; token?: string } {
  const raw = process.env.NOVALITE_ENV;
  const env: LogEnv = raw === "prod" || raw === "stage" ? raw : "dev";
  return {
    env,
    release: process.env.NOVALITE_RELEASE || undefined,
    app: process.env.NOVALITE_APP || undefined,
    url: process.env.INSIGHTS_URL || undefined,
    token: process.env.INSIGHTS_TOKEN || undefined,
  };
}

const defaultStdout = (line: string) => console.log(line);

export function createLogger(opts: LoggerOpts): Logger {
  const fromEnv = envFromProcess();
  const app = opts.app;
  const env = opts.env ?? fromEnv.env;
  const release = opts.release ?? fromEnv.release;
  const source = opts.source ?? "server";
  const stdout = opts.stdout ?? defaultStdout;
  const now = opts.now ?? (() => new Date());
  const transport =
    opts.transport ??
    createTransport({
      url: fromEnv.url,
      token: fromEnv.token,
      onDrop: (count, reason) => stdout(JSON.stringify({ ts: now().toISOString(), app, level: "warn", scope: "log.transport", message: "dropped events", dropped: count, reason })),
    });

  function emit(level: LogLevel, kind: "log" | "track", scope: string, message: string, attrs?: Record<string, unknown>, err?: unknown): LogEvent {
    const ctx = currentContext();
    const error = err === undefined ? undefined : toLogError(err);
    if (error) error.message = scrubText(error.message);
    const heavy = shouldShip({ level, kind });
    const event: LogEvent = {
      ts: now().toISOString(),
      app, env, release, source, level, kind, scope,
      message: scrubText(message),
      attrs: scrubAttrs(attrs),
      error,
      breadcrumbs: heavy && kind === "log" ? takeBreadcrumbs() : undefined,
      requestId: ctx.requestId === "process" ? undefined : ctx.requestId,
      tenant: ctx.tenant,
      userId: ctx.userId,
      fingerprint: "",
    };
    event.fingerprint = fingerprint(event);
    stdout(JSON.stringify(event));
    if (heavy) transport.enqueue(event);
    return event;
  }

  return {
    app,
    debug: (s, m, a) => emit("debug", "log", s, m, a),
    info: (s, m, a) => emit("info", "log", s, m, a),
    warn: (s, m, a, e) => emit("warn", "log", s, m, a, e),
    error: (s, m, a, e) => emit("error", "log", s, m, a, e),
    track: (name, a) => emit("info", "track", name, name, a),
    captureError: (err, a) => emit("error", "log", "error", toLogError(err).message, a, err),
    async softFail(scope, fn, fallback, attrs) {
      try {
        return await fn();
      } catch (err) {
        emit("warn", "log", scope, `soft-failed: ${toLogError(err).message}`, attrs, err);
        return fallback;
      }
    },
    flush: () => transport.flush(),
  };
}

let defaultLogger: Logger | null = null;

export function setDefaultLogger(l: Logger | null): void {
  defaultLogger = l;
}

export function configureLog(opts: LoggerOpts): Logger {
  defaultLogger = createLogger(opts);
  return defaultLogger;
}

export function getLogger(): Logger {
  if (!defaultLogger) defaultLogger = createLogger({ app: envFromProcess().app ?? "unconfigured" });
  return defaultLogger;
}

export const track: Logger["track"] = (name, attrs) => getLogger().track(name, attrs);
export const captureError: Logger["captureError"] = (err, attrs) => getLogger().captureError(err, attrs);
export const softFail: Logger["softFail"] = (scope, fn, fallback, attrs) => getLogger().softFail(scope, fn, fallback, attrs);
export const flush = (): Promise<void> => getLogger().flush();
