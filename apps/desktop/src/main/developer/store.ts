import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DeveloperHistoryEntry } from '../../shared/types';

/** What developer mode keeps on disk. `unlocked` only controls whether the Settings section is
 *  visible; it never turns access on. Access state is deliberately NOT persisted here. */
export type DeveloperFile = {
  unlocked: boolean;
  devtools: boolean;
  /** Set by the DevTools relaunch so the next start keeps the running SSH unit (Task 6). */
  relaunchKeepUntil?: number;
  history: DeveloperHistoryEntry[];
};

export const HISTORY_LIMIT = 50;

/** The slice of node:fs this store uses, injectable for tests. */
export type DeveloperFs = Pick<typeof import('node:fs'), 'readFileSync' | 'writeFileSync' | 'mkdirSync'>;

const defaults = (): DeveloperFile => ({ unlocked: false, devtools: false, history: [] });

const developerPath = (userDataDir: string): string => join(userDataDir, 'loadkit', 'developer.json');

const EVENTS: ReadonlySet<string> = new Set(['on', 'off', 'timeout', 'extended', 'login', 'key-added', 'key-removed']);

function isEntry(v: unknown): v is DeveloperHistoryEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return typeof e['at'] === 'number' && typeof e['event'] === 'string' && EVENTS.has(e['event'])
    && (e['detail'] === undefined || typeof e['detail'] === 'string');
}

/** Field-by-field validation: a hand-edited or future-version file degrades to defaults per
 *  field rather than crashing or letting a wrong type through. */
function parse(raw: unknown): DeveloperFile {
  const out = defaults();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (typeof r['unlocked'] === 'boolean') out.unlocked = r['unlocked'];
  if (typeof r['devtools'] === 'boolean') out.devtools = r['devtools'];
  if (typeof r['relaunchKeepUntil'] === 'number' && Number.isFinite(r['relaunchKeepUntil'])) out.relaunchKeepUntil = r['relaunchKeepUntil'];
  if (Array.isArray(r['history'])) out.history = r['history'].filter(isEntry).slice(0, HISTORY_LIMIT);
  return out;
}

function readFrom(fs: Pick<DeveloperFs, 'readFileSync'>, userDataDir: string): DeveloperFile {
  try {
    return parse(JSON.parse(fs.readFileSync(developerPath(userDataDir), 'utf8')));
  } catch {
    return defaults();
  }
}

/** Synchronous read for code that runs before `app.whenReady` (Task 6). Fail-soft. */
export function readDeveloperFileSync(userDataDir: string): DeveloperFile {
  return readFrom({ readFileSync }, userDataDir);
}

export function createDeveloperStore(userDataDir: string, fs: DeveloperFs = { readFileSync, writeFileSync, mkdirSync }) {
  const read = (): DeveloperFile => readFrom(fs, userDataDir);
  /** Never throws: a failed write only means the choice does not survive a restart. */
  const persist = (file: DeveloperFile): void => {
    try {
      const p = developerPath(userDataDir);
      fs.mkdirSync(dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(file));
    } catch { /* see above */ }
  };
  return {
    read,
    write(patch: Partial<DeveloperFile>): void {
      persist({ ...read(), ...patch });
    },
    appendHistory(entry: DeveloperHistoryEntry): void {
      const current = read();
      persist({ ...current, history: [entry, ...current.history].slice(0, HISTORY_LIMIT) });
    },
  };
}

export type DeveloperStore = ReturnType<typeof createDeveloperStore>;
