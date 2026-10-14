import { join } from 'node:path';

/** Bump whenever the report starts sending something the previous consent screen did not
 *  disclose. A saved answer with a missing or older version counts as undecided, so the person is
 *  asked again and nothing is sent until they answer. Version 2: fix results (apply/revert
 *  outcomes) ride along with the report. */
export const CONSENT_VERSION = 2;

export type ConsentState = { decided: false } | { decided: true; enabled: boolean; decidedAt: string; version: number };

export function telemetryStatePath(userData: string): string {
  return join(userData, 'loadkit', 'telemetry.json');
}

/** Never throws. Anything but a literal `{ decided: true, enabled: <boolean>, version: CONSENT_VERSION }` is
 *  undecided (a missing or older version too, so a changed disclosure is re-asked): the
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
    const p = parsed as { decided?: unknown; enabled?: unknown; decidedAt?: unknown; version?: unknown };
    if (p.decided !== true || typeof p.enabled !== 'boolean') return { decided: false };
    if (p.version !== CONSENT_VERSION) return { decided: false };
    return { decided: true, enabled: p.enabled, decidedAt: typeof p.decidedAt === 'string' ? p.decidedAt : '', version: CONSENT_VERSION };
  } catch {
    return { decided: false };
  }
}

/** DELIBERATELY lets a write error propagate — the IPC layer turns it into `{ ok: false }` so the
 *  UI never shows a state that was not saved. */
export function saveConsent(writeText: (p: string, s: string) => void, path: string, enabled: boolean, now: () => string): ConsentState {
  const state = { decided: true as const, enabled, decidedAt: now(), version: CONSENT_VERSION };
  writeText(path, JSON.stringify(state, null, 2));
  return state;
}
