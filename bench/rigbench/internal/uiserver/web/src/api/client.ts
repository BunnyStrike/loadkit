import { z } from 'zod';
import { ApiError } from './schemas';

export class ApiFailure extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Parses every response through a zod schema. An unparseable body is an error
 * state, never a partial render: this API's whole contract is that a number
 * arrives with its evidence, so a shape we do not recognise must not be
 * displayed as if we did.
 */
async function request<T>(path: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(path, init);
  const text = await res.text();

  if (!res.ok) {
    // Every non-2xx from this API is {"error": "..."} and that message is
    // written to be shown to an operator verbatim - it names the failing
    // check. Surface it; do not replace it with a generic string.
    const parsed = ApiError.safeParse(JSON.parse(text || '{}'));
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : `HTTP ${res.status}`);
  }

  const json = JSON.parse(text);
  const result = schema.safeParse(json);
  if (!result.success) {
    throw new ApiFailure(res.status, `unexpected response shape from ${path}: ${result.error.message}`);
  }
  return result.data;
}

export function apiGet<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return request(path, { method: 'GET' }, schema);
}

/**
 * Content-Type: application/json is REQUIRED by the server's local-caller
 * gate - it is what forces a CORS preflight and blocks form-based CSRF, so a
 * POST without it is refused with 403.
 */
export function apiPost<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, schema);
}
