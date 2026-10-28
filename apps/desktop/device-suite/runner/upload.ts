// The client for rig-api's device-suite routes: upload a finished run, and look up which checks
// were flaky last time. The token never appears in a log, an error or a reason.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RunSummary } from './report';

const TOKEN_KEY = 'LOADKIT_DEVICE_SUITE_TOKEN';
/** rig-api refuses a larger body with 413; checking here saves a round trip and says why. */
const MAX_BODY_BYTES = 512 * 1024;

export interface ApiDeps {
  fetch: typeof fetch;
  token: string | undefined;
  apiOrigin: string;
}

export function apiOrigin(env: Record<string, string | undefined> = process.env): string {
  return env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
}

// The same KEY=VALUE reading as scripts/release-publish.ts uses for its S3 keys.
function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && m[1]) out[m[1]] = (m[2] ?? '').replace(/^["']|["']$/g, '');
  }
  return out;
}

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export interface TokenSources {
  env?: Record<string, string | undefined>;
  /** The file's text, or undefined when it does not exist or cannot be read. */
  readFile?: (path: string) => string | undefined;
  appEnvPath?: string;
  rootEnvPath?: string;
}

/** The environment first, then the app's .env.prod, then the repo root .env. Empty counts as unset. */
export function readSuiteToken(deps: TokenSources = {}): string | undefined {
  const env = deps.env ?? process.env;
  const readFile =
    deps.readFile ??
    ((path: string) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    });
  const fromEnv = env[TOKEN_KEY];
  if (fromEnv) return fromEnv;
  for (const path of [deps.appEnvPath ?? `${REPO_ROOT}apps/loadkit-desktop/.env.prod`, deps.rootEnvPath ?? `${REPO_ROOT}.env`]) {
    const text = readFile(path);
    const value = text === undefined ? undefined : parseEnvFile(text)[TOKEN_KEY];
    if (value) return value;
  }
  return undefined;
}

const NO_TOKEN = `${TOKEN_KEY} is not set (environment, apps/loadkit-desktop/.env.prod or the root .env)`;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const without = (text: string, secret: string | undefined) => (secret ? text.split(secret).join('[token]') : text);

/** Uploads the run. Never throws: a failure comes back as a reason that names what went wrong. */
export async function uploadRun(
  summary: RunSummary,
  deps: ApiDeps,
): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  if (!deps.token) return { ok: false, reason: NO_TOKEN };
  const body = JSON.stringify(summary);
  const bytes = Buffer.byteLength(body);
  if (bytes > MAX_BODY_BYTES) {
    return { ok: false, reason: `the run is ${Math.ceil(bytes / 1024)} KB, over the 512 KB limit; nothing was sent` };
  }
  try {
    const res = await deps.fetch(`${deps.apiOrigin}/api/v1/device-suite/runs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deps.token}`, 'Content-Type': 'application/json' },
      body,
    });
    if (res.status === 401) return { ok: false, reason: `rig-api rejected the token (401); check ${TOKEN_KEY}` };
    if (res.status === 409) return { ok: false, reason: `rig-api already has run ${summary.runId} (409 duplicate runId)` };
    if (res.status === 413) return { ok: false, reason: 'rig-api refused the body as too large (413)' };
    if (!res.ok) return { ok: false, reason: `rig-api answered HTTP ${res.status}` };
    const reply = (await res.json()) as { id?: unknown };
    if (typeof reply.id !== 'string' || reply.id === '') return { ok: false, reason: 'rig-api accepted the run but sent no id' };
    return { ok: true, id: reply.id };
  } catch (e) {
    return { ok: false, reason: `network error: ${without(messageOf(e), deps.token)}` };
  }
}

/** The ids of the checks that were flaky in the device's latest run. Throws when it cannot find out. */
export async function fetchPreviousFlaky(device: string, deps: ApiDeps): Promise<string[]> {
  if (!deps.token) throw new Error(NO_TOKEN);
  let res: Response;
  try {
    res = await deps.fetch(`${deps.apiOrigin}/api/v1/device-suite/previous?device=${encodeURIComponent(device)}`, {
      headers: { Authorization: `Bearer ${deps.token}` },
    });
  } catch (e) {
    throw new Error(`network error: ${without(messageOf(e), deps.token)}`);
  }
  if (res.status !== 200) throw new Error(`rig-api answered HTTP ${res.status}`);
  const reply = (await res.json()) as { flaky?: unknown };
  if (!Array.isArray(reply.flaky) || !reply.flaky.every((id) => typeof id === 'string')) {
    throw new Error('rig-api sent no flaky list');
  }
  return reply.flaky as string[];
}
