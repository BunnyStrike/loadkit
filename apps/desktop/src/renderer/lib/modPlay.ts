import { useEffect, useLayoutEffect, useRef } from 'react';
import { atom, useSetAtom } from 'jotai';
import { isInstalledLibraryGame, libraryGameKey, type LibraryGame } from '@shared/types';

/**
 * A Steam tile (or a second Loadkit) asked to play a mod: open the page the mod is on and press Play through the usual
 * checks. The page does the pressing (ManagedModPanel), so Setup, Repair or "not supported" shows instead whenever Play is not
 * simply allowed. These atoms carry the request from the app shell to that page.
 */

/** Said when the mod to play is not here. Plain words, never an error. */
export const NOT_INSTALLED_NOTICE = "That mod isn't installed on this device.";
/** The mods live on Half-Life's page. */
const MODS_GAME_KEY = 'steam:70';
/** A request is acted on only if the page it opens shows up promptly; an old one is dropped, so opening the page much later never
 *  starts a game nobody asked for just then. */
export const PLAY_REQUEST_LIFETIME_MS = 60_000;

export const pendingModPlayAtom = atom<{ modId: string; at: number } | null>(null);
/** Something to tell the person about a request that could not even reach a page ('' for nothing). */
export const modPlayNoticeAtom = atom('');

/** Listens for play requests from main and calls `open` with Half-Life's library entry, after noting which mod to play. */
export function usePlayRequests(open: (entry: LibraryGame) => void): void {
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
        let entry: LibraryGame | undefined;
        try {
          const found = (await window.loadkit.getGameLibrary()).find((e) => isInstalledLibraryGame(e) && libraryGameKey(e) === MODS_GAME_KEY);
          entry = found && isInstalledLibraryGame(found) ? found : undefined;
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
