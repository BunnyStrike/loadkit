import { useCallback, useEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import type { ModId, ModView } from '@shared/mods';
import { platformAtom } from '../input/inputMode';

/** The only game with mods today. */
export const MODS_GAME_KEY = 'steam:70';

export interface ModsState {
  /** One view per catalogued mod per Half-Life installation (and each installed mod the catalog dropped). */
  views: ModView[];
  /** The mods in the library, newest first. */
  libraryMods: ModId[];
  /** The first answer has arrived (or failed). */
  loaded: boolean;
  /** The mods could not be read at all (no Steam, a broken folder). */
  failed: boolean;
}

/**
 * The mods Loadkit knows for a game, with the library: what the Mods tab and a mod's page both draw. `refresh` reads again and resolves
 * with the new views (a failure rejects, and marks the state failed); a late answer never overwrites a newer one, and nothing is set
 * once the component is gone. `null` for a game that has no mods: nothing is asked of main.
 */
export function useMods(gameKey: string | null = MODS_GAME_KEY): ModsState & { refresh(): Promise<ModView[]> } {
  const [state, setState] = useState<ModsState>({ views: [], libraryMods: [], loaded: false, failed: false });
  const live = useRef(true);
  const sequence = useRef(0);
  // Only SteamOS runs mods. Anywhere else a mod that cannot be read (no Steam at all, say) is the plain "not available" state, not a failure.
  const runsMods = useRef(true);
  const os = useAtomValue(platformAtom).os;
  useEffect(() => { runsMods.current = os === 'linux'; });
  const refresh = useCallback(async () => {
    if (gameKey === null) return [];
    const mine = ++sequence.current;
    try {
      const [views, libraryMods] = await Promise.all([
        window.loadkit.mods.list(gameKey),
        // The library is a nicety here: if it cannot be read the mods still show, and what was last known stays.
        Promise.resolve(window.loadkit.mods.libraryMods?.()).catch(() => undefined),
      ]);
      if (live.current && mine === sequence.current) setState((previous) => ({ views, libraryMods: libraryMods ?? previous.libraryMods, loaded: true, failed: false }));
      return views;
    } catch (error) {
      if (!runsMods.current) {
        if (live.current && mine === sequence.current) setState((previous) => ({ ...previous, views: [], loaded: true, failed: false }));
        return [];
      }
      if (live.current && mine === sequence.current) setState((previous) => ({ ...previous, loaded: true, failed: true }));
      throw error;
    }
  }, [gameKey]);
  useEffect(() => {
    live.current = true;
    // A turn later, so the first answer never sets state inside the effect itself.
    if (gameKey !== null) void Promise.resolve().then(refresh).catch(() => undefined);
    return () => { live.current = false; };
  }, [gameKey, refresh]);
  return { ...state, refresh };
}
