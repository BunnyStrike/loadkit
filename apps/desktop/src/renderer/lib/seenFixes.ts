/** Which fixes the user has already been shown, so a tile can say "New fix" only for ones that
 *  arrived since. Renderer-only preference in `loadkit:`-prefixed localStorage, like the
 *  pre-launch dismissals (see prelaunch.ts for why that is acceptable): clearing storage just
 *  re-seeds, so nothing shows as new on a fresh start. */
const PREFIX = 'loadkit:seen-fixes:';
const SEEDED_KEY = 'loadkit:seen-fixes-seeded';

export interface SeenFixes {
  /** Records every currently-applicable id so a fresh install shows no badges. Runs until a seed that
   *  contained at least one id has been stored (flag key), then never again. */
  seed(byGame: Record<string, string[]>): void;
  markSeen(gameKey: string, ids: string[]): void;
  /** Ids that are applicable, not applied and not yet seen. */
  newFixes(gameKey: string, applicableIds: string[], appliedIds: string[]): string[];
}

export function createSeenFixes(storage: Pick<Storage, 'getItem' | 'setItem'>): SeenFixes {
  const read = (gameKey: string): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(PREFIX + gameKey) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch { return []; }
  };
  const write = (gameKey: string, ids: string[]) => {
    try { storage.setItem(PREFIX + gameKey, JSON.stringify([...new Set(ids)])); } catch { /* best effort */ }
  };
  const seeded = (): boolean => { try { return storage.getItem(SEEDED_KEY) === '1'; } catch { return false; } };
  return {
    seed(byGame) {
      if (seeded()) return;
      for (const [key, ids] of Object.entries(byGame)) if (ids.length) write(key, [...read(key), ...ids]);
      // Only a seed that actually saw fixes closes the window: an all-empty map (catalog or library
      // not loaded yet) records nothing and leaves the next push to seed, so late-arriving ids
      // are baseline, never "new".
      if (Object.values(byGame).some((ids) => ids.length)) {
        try { storage.setItem(SEEDED_KEY, '1'); } catch { /* best effort */ }
      }
    },
    markSeen(gameKey, ids) {
      if (ids.length) write(gameKey, [...read(gameKey), ...ids]);
    },
    newFixes(gameKey, applicableIds, appliedIds) {
      if (!seeded()) return [];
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
