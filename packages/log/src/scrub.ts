export const REDACTED = "[redacted]";

const KEY_RE = /token|secret|password|passwd|authorization|cookie|session|api[_-]?key|email/i;

/** Anchored: is this whole string a secret-shaped value? */
const VALUE_RES: RegExp[] = [
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/, // email
  /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/, // JWT
  /^(sk|rk|pk|whsec)_[A-Za-z0-9_]{8,}$/, // Stripe-shaped
  /^Bearer\s+\S+$/i,
  /^(cfat_|re_)[A-Za-z0-9_-]{8,}$/, // Cloudflare / Resend
];

/** Unanchored, global: secret-shaped substrings inside prose. */
const TEXT_RES: RegExp[] = [
  /[^\s@"']+@[^\s@"']+\.[^\s@"']+/g,
  /\b(sk|rk|pk|whsec)_[A-Za-z0-9_]{8,}/g,
  /\bBearer\s+\S+/gi,
  /\b(cfat_|re_)[A-Za-z0-9_-]{8,}/g,
  /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

const MAX_DEPTH = 6;
const MAX_ARRAY = 50;
const MAX_STRING = 2048;
const MAX_ATTRS_BYTES = 8192;

function scrubString(s: string): string {
  if (VALUE_RES.some((re) => re.test(s))) return REDACTED;
  return s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}…[truncated]` : s;
}

function scrubValue(v: unknown, depth: number): unknown {
  if (v == null) return v;
  if (typeof v === "string") return scrubString(v);
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Error) return { name: v.name, message: scrubText(v.message) };
  if (depth >= MAX_DEPTH) return "[depth]";
  if (Array.isArray(v)) return v.slice(0, MAX_ARRAY).map((x) => scrubValue(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = KEY_RE.test(k) ? REDACTED : scrubValue(val, depth + 1);
    }
    return out;
  }
  return String(v);
}

export function scrubAttrs(attrs: unknown): Record<string, unknown> | undefined {
  if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) return undefined;
  const out = scrubValue(attrs, 0) as Record<string, unknown>;
  const json = JSON.stringify(out);
  if (json.length <= MAX_ATTRS_BYTES) return out;
  return { _truncated: true, preview: json.slice(0, MAX_ATTRS_BYTES - 64) };
}

export function scrubText(s: string): string {
  let out = s;
  for (const re of TEXT_RES) out = out.replace(re, REDACTED);
  return out;
}
