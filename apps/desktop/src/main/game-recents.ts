import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// When each installed game was last launched from LoadKit, newest first, keyed the same way as
// everywhere else in the library (libraryGameKey: `store:appId`). Feeds Home's "Continue
// playing" banner and "Recently played" shelf. Local only: it records launches LoadKit made,
// not playtime, and never leaves the machine.

export interface GameRecent {
  key: string;
  /** ISO 8601 timestamp of the launch. */
  at: string;
}

export interface GameRecentsDeps {
  readFile: (path: string) => string;
  writeFile: (path: string, data: string) => void;
}

export const nodeGameRecentsDeps: GameRecentsDeps = {
  readFile: (path) => readFileSync(path, 'utf-8'),
  writeFile: (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode: 0o600 });
  },
};

/** How many games are remembered. Home shows far fewer; this just bounds the file. */
export const MAX_GAME_RECENTS = 50;

/** Fails closed to []: a missing or corrupt file means "nothing played yet", never a crash. */
export function readGameRecents(path: string, deps: GameRecentsDeps = nodeGameRecentsDeps): GameRecent[] {
  try {
    const parsed: unknown = JSON.parse(deps.readFile(path));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r): r is GameRecent =>
      !!r && typeof r === 'object'
      && typeof (r as GameRecent).key === 'string' && (r as GameRecent).key.length > 0
      && typeof (r as GameRecent).at === 'string' && !Number.isNaN(Date.parse((r as GameRecent).at)));
  } catch {
    return [];
  }
}

/** Move `key` to the front with timestamp `at`. Best-effort: a failed write costs the banner
 *  its freshness, never the launch that triggered it. */
export function recordGamePlayed(path: string, key: string, at: string, deps: GameRecentsDeps = nodeGameRecentsDeps): void {
  const next = [{ key, at }, ...readGameRecents(path, deps).filter((r) => r.key !== key)].slice(0, MAX_GAME_RECENTS);
  try {
    deps.writeFile(path, JSON.stringify(next));
  } catch (err) {
    console.warn('[loadkit] could not record the last-played game:', err);
  }
}
