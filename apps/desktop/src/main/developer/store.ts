import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEVELOPER_TOOL_IDS, type DeveloperHistoryEntry, type DeveloperToolId } from '../../shared/types';

/** What developer mode keeps on disk. `unlocked` only controls whether the Settings section is
 *  visible; it never turns access on. Access state is deliberately NOT persisted here. */
export type DeveloperFile = {
  unlocked: boolean;
  devtools: boolean;
  /** Set by the DevTools relaunch so the next start keeps the running SSH unit (Task 6). */
  relaunchKeepUntil?: number;
  history: DeveloperHistoryEntry[];
  /** Which developer tools are on. Every tool starts off, and turning developer mode off clears them. */
  tools: Record<DeveloperToolId, boolean>;
};

export const HISTORY_LIMIT = 50;

/** The slice of node:fs this store uses, injectable for tests. */
export type DeveloperFs = Pick<typeof import('node:fs'), 'readFileSync' | 'writeFileSync' | 'mkdirSync'>;

export const toolsOff = (): Record<DeveloperToolId, boolean> =>
  Object.fromEntries(DEVELOPER_TOOL_IDS.map(id => [id, false])) as Record<DeveloperToolId, boolean>;

const defaults = (): DeveloperFile => ({ unlocked: false, devtools: false, history: [], tools: toolsOff() });

const developerPath = (userDataDir: string): string => join(userDataDir, 'loadkit', 'developer.json');

const EVENTS: ReadonlySet<string> = new Set(['on', 'off', 'timeout', 'extended', 'login', 'key-added', 'key-removed', 'mode-on', 'mode-off', 'tool-on', 'tool-off']);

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
  const tools = r['tools'];
  // Only an explicit `true` turns a tool on; anything else (missing, wrong type, unknown id) is off.
  // A tool can't be on while developer mode itself is off.
  if (out.unlocked && tools && typeof tools === 'object') {
    for (const id of DEVELOPER_TOOL_IDS) out.tools[id] = (tools as Record<string, unknown>)[id] === true;
  }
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
