import { z } from "zod";

const encoder = new TextEncoder();
const fail = (): never => { throw new Error("Invalid protocol 3 JSON"); };

/** Reject unpaired UTF-16 before TextEncoder can replace it with U+FFFD. */
export function assertUnicodeV3(value: string): void {
  for (let i = 0; i < value.length; i++) {
    const n = value.charCodeAt(i);
    if (n >= 0xd800 && n <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail();
    } else if (n >= 0xdc00 && n <= 0xdfff) fail();
  }
}

/** Bounded JSON lexer: JSON.parse alone loses duplicate keys and number spellings. */
export function parseJsonV3(input: string | Uint8Array, maxBytes: number, memberByteLimits: Readonly<Record<string, number>> = {}): unknown {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail();
  let text: string;
  if (typeof input === "string") {
    if (input.length > maxBytes) throw new Error("Protocol 3 byte limit exceeded");
    assertUnicodeV3(input);
    if (encoder.encode(input).byteLength > maxBytes) throw new Error("Protocol 3 byte limit exceeded");
    text = input;
  } else {
    if (!(input instanceof Uint8Array)) fail();
    if (input.byteLength > maxBytes) throw new Error("Protocol 3 byte limit exceeded");
    // ignoreBOM preserves a BOM so the lexer rejects it rather than silently removing it.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input);
  }
  let at = 0;
  const ws = () => { while (/[\t\n\r ]/.test(text[at] ?? "x")) at++; };
  const string = (): string => {
    if (text[at++] !== '"') fail();
    const start = at - 1;
    while (at < text.length) {
      const ch = text[at++];
      if (ch === '"') {
        const value: unknown = JSON.parse(text.slice(start, at));
        if (typeof value !== "string") return fail();
        assertUnicodeV3(value);
        return value;
      }
      if (ch === "\\") at++;
    }
    return fail();
  };
  const value = (depth: number): unknown => {
    if (depth > 64) fail();
    ws();
    const ch = text[at];
    if (ch === '"') return string();
    if (ch === "{") {
      at++; ws();
      const out: Record<string, unknown> = Object.create(null);
      const seen = new Set<string>();
      if (text[at] === "}") { at++; return out; }
      while (true) {
        ws(); const key = string();
        if (seen.has(key)) fail();
        seen.add(key); ws();
        if (text[at++] !== ":") fail();
        const start = at;
        out[key] = value(depth + 1);
        const limit = depth === 0 ? memberByteLimits[key] : undefined;
        if (limit !== undefined && encoder.encode(text.slice(start, at)).byteLength > limit)
          throw new Error("Protocol 3 member byte limit exceeded");
        ws();
        const next = text[at++];
        if (next === "}") return out;
        if (next !== ",") fail();
      }
    }
    if (ch === "[") {
      at++; ws(); const out: unknown[] = [];
      if (text[at] === "]") { at++; return out; }
      while (true) {
        out.push(value(depth + 1)); ws();
        const next = text[at++];
        if (next === "]") return out;
        if (next !== ",") fail();
      }
    }
    for (const [token, result] of [["true", true], ["false", false], ["null", null]] as const) {
      if (text.startsWith(token, at)) { at += token.length; return result; }
    }
    const match = /^-?(?:0|[1-9][0-9]*)/.exec(text.slice(at));
    if (!match) return fail();
    at += match[0].length;
    const n = Number(match[0]);
    if (!Number.isSafeInteger(n) || Object.is(n, -0)) fail();
    return n;
  };
  const result = value(0); ws();
  if (at !== text.length) fail();
  return result;
}

/** Checks each chunk before retaining it; Content-Length never establishes the bound. */
export async function readJsonBytesV3(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail();
  const reader = stream.getReader();
  const buffer = new Uint8Array(maxBytes);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail();
      if (value.byteLength > maxBytes - size) throw new Error("Protocol 3 byte limit exceeded");
      size += value.byteLength;
      // Copy immediately: producers may reuse buffers after enqueueing.
      buffer.set(value, size - value.byteLength);
    }
    return buffer.slice(0, size);
  } catch (error) {
    // Cancellation hooks are untrusted too; a hanging hook must not delay refusal.
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

function canonical(value: unknown, depth = 0): string {
  if (depth > 64) return fail();
  if (value === null) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) return fail();
    return JSON.stringify(value);
  }
  if (typeof value === "string") { assertUnicodeV3(value); return JSON.stringify(value); }
  if (Array.isArray(value)) {
    // Only ordinary dense JSON arrays; never call methods from the input.
    if (Object.getPrototypeOf(value) !== Array.prototype) fail();
    if (Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).length !== value.length + 1) fail();
    const members: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return fail();
      members.push(canonical(descriptor.value, depth + 1));
    }
    return `[${members.join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail();
    const keys = Object.keys(value);
    if (Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).length !== keys.length) fail();
    for (const key of keys) if (!("value" in Object.getOwnPropertyDescriptor(value, key)!)) fail();
    for (const key of keys) if (!/^[\x20-\x7e]+$/.test(key)) fail();
    keys.sort(); // Fixed ASCII member names; never localeCompare.
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key], depth + 1)}`).join(",")}}`;
  }
  return fail();
}

/** Validate original JSON before a schema can copy, transform, or read accessor fields. */
function validatedJson<T>(schema: z.ZodType<T>, input: unknown, maxBytes?: number): { value: T; bytes: Uint8Array } {
  const original = canonical(input);
  const bytes = encoder.encode(original);
  if (maxBytes !== undefined) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail();
    if (bytes.byteLength > maxBytes) throw new Error("Protocol 3 byte limit exceeded");
  }
  const value = schema.parse(input);
  if (original !== canonical(value)) throw new Error("Protocol 3 schemas must not transform input");
  return { value, bytes };
}

/** Shared boundary for object-input APIs, including trusted configuration. */
export function validateJsonV3<T>(schema: z.ZodType<T>, input: unknown, maxBytes?: number): T {
  return validatedJson(schema, input, maxBytes).value;
}

/** Explicit schema boundary; no implicit defaults/coercions in protocol schemas. */
export function canonicalBytesV3<T>(schema: z.ZodType<T>, input: unknown, maxBytes?: number): Uint8Array {
  return validatedJson(schema, input, maxBytes).bytes;
}
