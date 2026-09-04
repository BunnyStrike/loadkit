export type LogLevel = "debug" | "info" | "warn" | "error";
export const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
export type LogSource = "server" | "cron" | "browser" | "desktop";
export type LogEnv = "prod" | "stage" | "dev";
export type LogKind = "log" | "track";

export interface Breadcrumb {
  ts: string;
  scope: string;
  attrs?: Record<string, unknown>;
}

export interface LogError {
  name: string;
  message: string;
  stack?: string;
}

export interface LogEvent {
  ts: string;
  app: string;
  env: LogEnv;
  release?: string;
  source: LogSource;
  level: LogLevel;
  kind: LogKind;
  scope: string;
  message: string;
  attrs?: Record<string, unknown>;
  error?: LogError;
  breadcrumbs?: Breadcrumb[];
  requestId?: string;
  tenant?: string;
  userId?: string;
  fingerprint: string;
}

/** Only warnings, errors and product signals leave the process. */
export function shouldShip(e: Pick<LogEvent, "level" | "kind">): boolean {
  return e.kind === "track" || LEVEL_RANK[e.level] >= LEVEL_RANK.warn;
}

export function toLogError(err: unknown): LogError {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack };
  return { name: "Error", message: typeof err === "string" ? err : JSON.stringify(err) ?? String(err) };
}
