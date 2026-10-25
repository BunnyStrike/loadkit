import { useEffect, useRef } from 'react';
import { useAtom } from 'jotai';
import { PLAY_REQUEST_LIFETIME_MS, pendingModInstallAtom } from '../../lib/modPlay';
import { primaryControl } from '../../lib/modActions';
import { useModPlayRequest } from '../../lib/useModPlayRequest';
import { useMods } from '../../lib/useMods';
import { pageKey } from './pageKeys';
import { useModOperations } from './useModOperations';

/**
 * Everything a mod's own page needs to read and do: the mods (this one's views), what can be done to them, and the two requests a Steam
 * tile can make of the page (play this mod; install this mod, from "Install on this device"). `onChanged` runs after anything the page
 * shows may have changed.
 */
export function useModPage(gameKey: string, modId: string, onChanged?: () => void) {
  const mods = useMods(gameKey);
  const views = mods.views.filter((row) => row.modId === modId);
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  const ops = useModOperations({
    key: pageKey,
    refresh: async () => {
      const rows = await mods.refresh();
      changed.current?.();
      return rows;
    },
    primary: (rows) => {
      const mine = rows.filter((row) => row.modId === modId);
      const view = mine.find((row) => row.status === 'installed') ?? mine[0];
      return view ? pageKey(primaryControl(view), view) : pageKey('source');
    },
  });
  // A Steam tile asked for this mod to be played (lib/useModPlayRequest.ts); `ops.play` is the Play button's own handler.
  const request = useModPlayRequest({ play: (view) => ops.play(view), notify: ops.setNotice });
  const [install, setInstall] = useAtom(pendingModInstallAtom);
  const handled = useRef<object | null>(null);
  const { setError } = ops;
  const { prepare } = ops;
  useEffect(() => {
    if (!mods.loaded) return;
    if (mods.failed) {
      setError('Mod information is unavailable. Choose your Steam folder or try again.');
      request.failed();
      return;
    }
    request.settled(views);
    // "Install on this device" on this mod's tile: go straight to the preview, once, if installing is possible and the request is fresh.
    if (install && install.modId === modId && handled.current !== install) {
      handled.current = install;
      setInstall(null);
      const target = views.find((row) => row.status !== 'installed' && row.canDownload);
      if (target && Date.now() - install.at <= PLAY_REQUEST_LIFETIME_MS) void prepare(target, 'install', 'download');
    }
    // `views` is derived from `mods.views`; the request hook and the operations are read at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mods.views, mods.loaded, mods.failed, install]);
  return { mods, views, ops, keys: pageKey };
}
