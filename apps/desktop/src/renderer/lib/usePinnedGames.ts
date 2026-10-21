import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const NOTICE_MS = 4000;

export interface PinnedGames {
  /** Pinned game keys (`libraryGameKey`), newest first, exactly as main last delivered them. */
  keys: string[];
  keySet: Set<string>;
  /** Ask main to pin/unpin. Resolves true when main accepted it; false (with `notice` set briefly)
   *  when it refused. The list itself only ever changes through main's own pushes. */
  setPinned: (gameKey: string, on: boolean) => Promise<boolean>;
  /** Short on-screen message after a refused pin or unpin; cleared on its own. */
  notice: string | null;
}

/**
 * The pinned list, rendered only from what main delivers (getPinnedGames / onPinnedGamesChanged,
 * which also pushes optimistic updates and server rollbacks): there is no renderer-side guess to
 * drift from it. No bridge (tests, an older preload) reads as "nothing pinned".
 */
export function usePinnedGames(): PinnedGames {
  const [keys, setKeys] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const api = window.loadkit;
    if (typeof api?.onPinnedGamesChanged === 'function') return api.onPinnedGamesChanged(setKeys);
    if (typeof api?.getPinnedGames !== 'function') return;
    let live = true;
    void Promise.resolve(api.getPinnedGames()).then((k) => { if (live) setKeys(k); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const setPinned = useCallback(async (gameKey: string, on: boolean) => {
    try {
      await window.loadkit.setGamePinned(gameKey, on);
      return true;
    } catch {
      setNotice(on ? "Couldn't pin right now" : "Couldn't unpin right now");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
      return false;
    }
  }, []);

  const keySet = useMemo(() => new Set(keys), [keys]);
  return { keys, keySet, setPinned, notice };
}
