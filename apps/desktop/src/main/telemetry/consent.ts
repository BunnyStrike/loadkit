import { join } from 'node:path';

export type ConsentState = { decided: false } | { decided: true; enabled: boolean; decidedAt: string };

export function telemetryStatePath(userData: string): string {
  return join(userData, 'loadkit', 'telemetry.json');
}

/** Never throws. Anything but a literal `{ decided: true, enabled: <boolean> }` is undecided: the
 *  screen shows again and nothing is sent, which is the safe direction for a consent file. */
export function loadConsent(readText: (p: string) => string | null, path: string): ConsentState {
  let raw: string | null;
  try {
    raw = readText(path);
  } catch {
    return { decided: false };
  }
  if (raw === null) return { decided: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { decided: false };
    const p = parsed as { decided?: unknown; enabled?: unknown; decidedAt?: unknown };
    if (p.decided !== true || typeof p.enabled !== 'boolean') return { decided: false };
    return { decided: true, enabled: p.enabled, decidedAt: typeof p.decidedAt === 'string' ? p.decidedAt : '' };
  } catch {
    return { decided: false };
  }
}

/** DELIBERATELY lets a write error propagate — the IPC layer turns it into `{ ok: false }` so the
 *  UI never shows a state that was not saved. */
export function saveConsent(writeText: (p: string, s: string) => void, path: string, enabled: boolean, now: () => string): ConsentState {
  const state = { decided: true as const, enabled, decidedAt: now() };
  writeText(path, JSON.stringify(state, null, 2));
  return state;
}
