/** Which fixes the user has already been shown, so a tile can say "New fix" only for ones that
 *  arrived since. Renderer-only preference in `loadkit:`-prefixed localStorage, like the
 *  pre-launch dismissals (see prelaunch.ts for why that is acceptable): clearing storage just
 *  re-seeds, so nothing shows as new on a fresh start. */
const PREFIX = 'loadkit:seen-fixes:';
const KNOWN_KEY = 'loadkit:seen-fixes-known';

export interface SeenFixes {
  /** Per game: the first time a game appears (once any game has ids), its current ids are recorded as seen
   *  (no badge). Games already known are left alone, so only ids that arrive for them later are new. */
  seed(byGame: Record<string, string[]>): void;
  markSeen(gameKey: string, ids: string[]): void;
  /** Ids that are applicable, not applied and not yet seen. Nothing for a game with no baseline yet. */
  newFixes(gameKey: string, applicableIds: string[], appliedIds: string[]): string[];
}

export function createSeenFixes(storage: Pick<Storage, 'getItem' | 'setItem'>): SeenFixes {
  const readList = (key: string): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch { return []; }
  };
  const writeList = (key: string, ids: string[]) => {
    try { storage.setItem(key, JSON.stringify([...new Set(ids)])); } catch { /* best effort */ }
  };
  const read = (gameKey: string) => readList(PREFIX + gameKey);
  const write = (gameKey: string, ids: string[]) => writeList(PREFIX + gameKey, ids);
  const readKnown = () => new Set(readList(KNOWN_KEY));
  return {
    seed(byGame) {
      const known = readKnown();
      let changed = false;
      // Empty games count as known too (so their first fix is new), but only once ids exist somewhere:
      // either in this map or from an earlier seed. A fresh install with no ids at all stays open.
      const anyIds = known.size > 0 || Object.values(byGame).some((ids) => ids.length > 0);
      if (!anyIds) return;
      for (const [key, ids] of Object.entries(byGame)) {
        if (known.has(key)) continue;
        write(key, [...read(key), ...ids]);
        known.add(key);
        changed = true;
      }
      if (changed) writeList(KNOWN_KEY, [...known]);
    },
    markSeen(gameKey, ids) {
      if (!ids.length) return;
      write(gameKey, [...read(gameKey), ...ids]);
      const known = readKnown();
      if (!known.has(gameKey)) writeList(KNOWN_KEY, [...known, gameKey]);
    },
    newFixes(gameKey, applicableIds, appliedIds) {
      if (!readKnown().has(gameKey)) return [];
      const seen = new Set(read(gameKey));
      const applied = new Set(appliedIds);
      return applicableIds.filter((id) => !applied.has(id) && !seen.has(id));
    },
  };
}

/** The app-wide instance. Guarded: a locked-down webview can throw on `localStorage` access. */
export const seenFixes: SeenFixes = createSeenFixes({
  getItem: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* best effort */ } },
});
