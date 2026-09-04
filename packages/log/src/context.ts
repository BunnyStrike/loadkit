import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Breadcrumb } from "./event";
import { scrubAttrs } from "./scrub";

export const BREADCRUMB_LIMIT = 20;

export interface LogContext {
  requestId: string;
  breadcrumbs: Breadcrumb[];
  tenant?: string;
  userId?: string;
}

const als = new AsyncLocalStorage<LogContext>();
const processContext: LogContext = { requestId: "process", breadcrumbs: [] };

export function currentContext(): LogContext {
  return als.getStore() ?? processContext;
}

export function runWithContext<T>(init: Partial<LogContext>, fn: () => T): T {
  const ctx: LogContext = {
    requestId: init.requestId ?? randomUUID(),
    breadcrumbs: [],
    tenant: init.tenant,
    userId: init.userId,
  };
  return als.run(ctx, fn);
}

export function setContext(patch: { tenant?: string; userId?: string }): void {
  const ctx = currentContext();
  if (patch.tenant !== undefined) ctx.tenant = patch.tenant;
  if (patch.userId !== undefined) ctx.userId = patch.userId;
}

export function breadcrumb(scope: string, attrs?: Record<string, unknown>): void {
  const ctx = currentContext();
  ctx.breadcrumbs.push({ ts: new Date().toISOString(), scope, attrs: scrubAttrs(attrs) });
  while (ctx.breadcrumbs.length > BREADCRUMB_LIMIT) ctx.breadcrumbs.shift();
}

/** A copy of the current breadcrumbs. Does not clear them: every warn/error in the request carries them. */
export function takeBreadcrumbs(): Breadcrumb[] {
  return [...currentContext().breadcrumbs];
}
