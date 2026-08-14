import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Presentation } from './window';

const VALID: ReadonlySet<Presentation> = new Set(['auto', 'desktop', 'big-picture']);

function presentationPath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'presentation.json');
}

/** Reads the persisted manual presentation override. Fail-soft to `'auto'` on any problem — no
 *  file yet (fresh install), unparseable JSON, or a value outside the three recognized ones
 *  (e.g. hand-edited or from a future app version) — mirroring the read/parse-in-try/catch
 *  pattern the other small JSON stores in this file use (token-store.ts, flags/store.ts). */
export function readPresentationOverride(userDataDir: string): Presentation {
  try {
    const raw: unknown = JSON.parse(readFileSync(presentationPath(userDataDir), 'utf8'));
    const value = (raw as { value?: unknown } | null)?.value;
    return typeof value === 'string' && VALID.has(value as Presentation) ? (value as Presentation) : 'auto';
  } catch {
    return 'auto';
  }
}

/** Persists the manual presentation override. Never throws — a failed write just means the
 *  choice doesn't survive a restart, not a crash. */
export function writePresentationOverride(userDataDir: string, value: Presentation): void {
  try {
    const p = presentationPath(userDataDir);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ value }));
  } catch {
    /* ignore — see doc comment above */
  }
}
