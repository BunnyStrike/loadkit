import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LibraryService } from './library';

// Pinned games (`libraryGameKey`, newest first). Signed in, the account owns them (library.ts syncs
// and queues the writes). Signed out they live in a local file, and on the next sign-in they are
// unioned into the account and the file is cleared.

export interface PinnedGamesFileDeps {
  readFile: (path: string) => string;
  writeFile: (path: string, data: string) => void;
}

export const nodePinnedGamesFileDeps: PinnedGamesFileDeps = {
  readFile: (path) => readFileSync(path, 'utf-8'),
  writeFile: (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode: 0o600 });
  },
};

/** Matches the server's per-account cap, so a local list never outgrows what the account accepts. */
export const MAX_LOCAL_PINS = 500;

/** Fails closed to []: a missing or corrupt file means "nothing pinned", never a crash. */
export function readLocalPins(path: string, deps: PinnedGamesFileDeps = nodePinnedGamesFileDeps): string[] {
  try {
    const parsed: unknown = JSON.parse(deps.readFile(path));
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((k): k is string => typeof k === 'string' && k.length > 0))];
  } catch {
    return [];
  }
}

export function writeLocalPins(path: string, keys: string[], deps: PinnedGamesFileDeps = nodePinnedGamesFileDeps): void {
  try {
    deps.writeFile(path, JSON.stringify(keys));
  } catch (e) {
    // Best-effort (a lost pin is an annoyance, not a crash), but say so: nothing else would.
    console.warn(`[loadkit] could not save ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface PinnedGamesDeps {
  getToken(): string | null;
  path: string;
  library: Pick<LibraryService, 'getLibrary' | 'togglePinnedGame' | 'cachedPinnedGames'>;
  /** Called with the current list after every change (push to the renderer). */
  notify(keys: string[]): void;
  files?: PinnedGamesFileDeps;
}

export interface PinnedGamesService {
  list(): Promise<string[]>;
  set(gameKey: string, on: boolean): Promise<void>;
  /** Union the signed-out pins into the account (POST only the missing ones), then clear the local file. */
  mergeOnSignIn(accountKeys: string[]): Promise<void>;
  /** Push the cached/local list to the renderer (no network). */
  publish(): Promise<void>;
  /** Session changed (sign-in/up, startup, sign-out): merge any local pins if signed in, then push the list. */
  sessionChanged(): Promise<void>;
}

export function createPinnedGamesService(deps: PinnedGamesDeps): PinnedGamesService {
  const files = deps.files ?? nodePinnedGamesFileDeps;

  async function list(): Promise<string[]> {
    if (!deps.getToken()) return readLocalPins(deps.path, files);
    const cached = await deps.library.cachedPinnedGames();
    if (cached.length > 0) {
      // Answer from the cache now; refresh in the background and push only if the account differs.
      void deps.library.getLibrary().then((lib) => {
        if (!lib.pinnedGames) return; // owner unknown / session changed: nothing to compare, keep what is shown
        const fresh = lib.pinnedGames.map(p => p.gameKey);
        if (fresh.join('\n') !== cached.join('\n')) deps.notify(fresh);
      }).catch(() => undefined);
      return cached;
    }
    const lib = await deps.library.getLibrary();
    return (lib.pinnedGames ?? []).map(p => p.gameKey);
  }

  async function mergeOnSignIn(accountKeys: string[]): Promise<void> {
    const local = readLocalPins(deps.path, files);
    if (local.length === 0) return;
    const have = new Set(accountKeys);
    // Oldest first, so the newest local pin ends up newest on the account too.
    const handled = new Set<string>(have);
    for (const key of local.filter(k => !have.has(k)).reverse()) {
      try { if ((await deps.library.togglePinnedGame(key, true)) !== false) handled.add(key); } catch { /* not accepted or queued: keep it local */ }
    }
    writeLocalPins(deps.path, local.filter(k => !handled.has(k)), files);
  }

  return {
    list,
    async set(gameKey, on) {
      if (deps.getToken()) {
        // The library service signals (onPinsChanged -> publish) as soon as the optimistic pin is cached,
        // and again if the server refuses it, so no full library fetch is needed here.
        await deps.library.togglePinnedGame(gameKey, on);
        return;
      }
      const rest = readLocalPins(deps.path, files).filter(k => k !== gameKey);
      writeLocalPins(deps.path, (on ? [gameKey, ...rest] : rest).slice(0, MAX_LOCAL_PINS), files);
      deps.notify(await list());
    },
    mergeOnSignIn,
    async publish() {
      deps.notify(deps.getToken() ? await deps.library.cachedPinnedGames() : readLocalPins(deps.path, files));
    },
    async sessionChanged() {
      if (deps.getToken() && readLocalPins(deps.path, files).length > 0) {
        const lib = await deps.library.getLibrary();
        await mergeOnSignIn((lib.pinnedGames ?? []).map(p => p.gameKey));
      }
      deps.notify(await list());
    },
  };
}
