import { createHash } from "node:crypto";

export function normaliseMessage(m: string): string {
  return m
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, "<id>")
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/"[^"]*"|'[^']*'/g, '""')
    .replace(/\d+/g, "#")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const FRAME_RE = /at\s+(?:async\s+)?(?:(\S+)\s+\()?(.+?):\d+:\d+\)?\s*$/;

/** First stack frame inside our own code, as `path fn`, with the repo prefix and line numbers dropped. */
export function topFrame(stack: string | undefined, app: string): string {
  if (!stack) return "";
  for (const line of stack.split("\n").slice(1)) {
    const inApp = line.includes(`/apps/${app}/`) || line.includes("/packages/");
    if (!inApp || line.includes("/node_modules/")) continue;
    const m = line.match(FRAME_RE);
    if (!m) continue;
    const fn = m[1] ?? "";
    const full = m[2] ?? "";
    const idx = full.search(/\/(apps|packages)\//);
    const file = idx >= 0 ? full.slice(idx + 1) : full;
    return fn ? `${file} ${fn}` : file;
  }
  return "";
}

export function fingerprint(e: { app: string; scope: string; message: string; error?: { stack?: string } }): string {
  const key = [e.app, e.scope, normaliseMessage(e.message), topFrame(e.error?.stack, e.app)].join("\n");
  return createHash("sha1").update(key).digest("hex");
}
