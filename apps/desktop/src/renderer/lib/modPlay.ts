import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { atom, useSetAtom } from 'jotai';
import { libraryGameKey, type GameLibraryEntry } from '@shared/types';

/**
 * A Steam tile (or a second Loadkit) asked to play a mod: open the mod's own page and press Play through the usual
 * checks. The page does the pressing (screens/ModDetails.tsx, through lib/useModPlayRequest.ts), so Setup, Repair or "not supported" shows instead whenever Play is not
 * simply allowed. These atoms carry the request from the app shell to that page.
 */

/** Said when the mod to play is not here. Plain words, never an error. */
export const NOT_INSTALLED_NOTICE = "That mod isn't installed on this device.";
/** A request is acted on only if the page it opens shows up promptly; an old one is dropped, so opening the page much later never
 *  starts a game nobody asked for just then. */
export const PLAY_REQUEST_LIFETIME_MS = 60_000;

export const pendingModPlayAtom = atom<{ modId: string; at: number } | null>(null);
/** "Install on this device" was pressed on a mod's tile: its page, once open and loaded, goes straight to the install preview. Same
 *  freshness rule as a play request; the preview still asks before anything is changed. */
export const pendingModInstallAtom = atom<{ modId: string; at: number } | null>(null);
/** Asks the next page of this mod to go straight to its install preview ("Install on this device" on a tile). */
export function useAskToInstallMod(): (modId: string) => void {
  const set = useSetAtom(pendingModInstallAtom);
  return useCallback((modId: string) => set({ modId, at: Date.now() }), [set]);
}
/** Something to tell the person about a request that could not even reach a page ('' for nothing). */
export const modPlayNoticeAtom = atom('');

/** Listens for play requests from main and calls `open` with the mod's library entry (installed here or not: the page says which),
 *  after noting which mod to play. A mod that is neither in the library nor installed has no page, so the person is told instead. */
export function usePlayRequests(open: (entry: GameLibraryEntry) => void): void {
  const setPending = useSetAtom(pendingModPlayAtom);
  const setNotice = useSetAtom(modPlayNoticeAtom);
  const openRef = useRef(open);
  useLayoutEffect(() => { openRef.current = open; });
  useEffect(() => {
    const mods = window.loadkit?.mods;
    if (!mods?.onPlayRequest) return;
    let live = true;
    const stop = mods.onPlayRequest((modId) => {
      void (async () => {
        let entry: GameLibraryEntry | undefined;
        try {
          entry = (await window.loadkit.getGameLibrary()).find((e) => libraryGameKey(e) === `mod:${modId}`);
        } catch {
          entry = undefined;
        }
        if (!live) return;
        if (!entry) {
          setNotice(NOT_INSTALLED_NOTICE);
          return;
        }
        setNotice('');
        setPending({ modId, at: Date.now() });
        openRef.current(entry);
      })();
    });
    return () => { live = false; stop(); };
  }, [setPending, setNotice]);
}
