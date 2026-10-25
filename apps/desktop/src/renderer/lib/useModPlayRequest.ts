import { useCallback, useEffect, useMemo, useRef } from 'react';
import { doesFocusableExist, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useStore } from 'jotai';
import type { ModView } from '@shared/mods';
import { NOT_INSTALLED_NOTICE, PLAY_REQUEST_LIFETIME_MS, pendingModPlayAtom } from './modPlay';

/**
 * A mods page's side of "a Steam tile asked to play this mod" (see lib/modPlay.ts). One mechanism for every case: the request waits in
 * `pendingModPlayAtom` until the page has loaded its mods, then it is taken, exactly once, whether the page was just opened for it or was
 * already on screen (a subscription covers that). Play goes through `play`, the Play button's own handler; when Play is not allowed
 * the control that fixes that gets the controller instead, and a mod that is not here says so.
 *
 * The page tells the hook what it has loaded: `settled(views)` after each load, `failed()` when it could not load.
 */
export function useModPlayRequest(options: { play(view: ModView): unknown; notify(text: string): void; /** A control that is always on the page, for when the one asked for is not there. */ fallbackFocus?: string }) {
  const store = useStore();
  const shown = useRef<{ loaded: boolean; views: ModView[] }>({ loaded: false, views: [] });
  const answer = useRef<(request: { modId: string; at: number }, views: ModView[]) => void>(() => {});
  useEffect(() => {
    answer.current = (request, views) => {
      if (Date.now() - request.at > PLAY_REQUEST_LIFETIME_MS) return;
      const view = views.find((row) => row.modId === request.modId);
      // Only a control that exists gets the controller; a key nothing owns would leave nothing focused.
      const focusOn = (key: string) => setTimeout(() => setFocus(doesFocusableExist(key) ? key : (options.fallbackFocus ?? 'game-details::back')), 0);
      if (!view) {
        options.notify(NOT_INSTALLED_NOTICE);
        focusOn('managed-mod-steam-folder');
        return;
      }
      const id = view.installationId;
      if (view.status === 'installed' && view.canLaunch) {
        void options.play(view);
        focusOn(`managed-mod-play-${id}`);
      } else if (view.status === 'installed' || view.status === 'recovery-needed') {
        focusOn(
          view.setup ? (view.setup.canConfigure ? `managed-mod-configure-${id}` : `managed-mod-recheck-${id}`)
            : view.canRecover ? `managed-mod-recover-${id}`
            : view.canImport ? `managed-mod-import-${id}`
            : `managed-mod-source-${id}`,
        );
      } else {
        options.notify(NOT_INSTALLED_NOTICE);
        focusOn(view.canDownload ? `managed-mod-download-${id}` : `managed-mod-source-${id}`);
      }
    };
  });
  /** Answers a pending request, at most once: the atom is emptied before anything is done with it. */
  const take = useCallback(() => {
    const request = store.get(pendingModPlayAtom);
    if (!request || !shown.current.loaded) return;
    store.set(pendingModPlayAtom, null);
    answer.current(request, shown.current.views);
  }, [store]);
  // A request that arrives after the mods are already on screen.
  useEffect(() => store.sub(pendingModPlayAtom, take), [store, take]);
  const settled = useCallback((views: ModView[]) => {
    shown.current = { loaded: true, views };
    take();
  }, [take]);
  const failed = useCallback(() => store.set(pendingModPlayAtom, null), [store]); // the page says what is wrong; there is nothing to play
  return useMemo(() => ({ settled, failed }), [settled, failed]);
}
