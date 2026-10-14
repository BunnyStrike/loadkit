import { useEffect, useState } from 'react';
import type { LibraryGame } from '@shared/types';

/** The one-line "Running with" summary for a game's hero: the Proton build the next Play uses.
 *  Null until known — never a placeholder, never "0 fixes" (spec §4). Reads the same
 *  launch-profile view LaunchSettings shows; `refreshKey` (e.g. the visible tab) re-reads it so
 *  a build picked in LaunchSettings shows up here. */
export function useLaunchSummary(entry: LibraryGame, refreshKey: string | number = 0): { runnerLabel: string } | null {
  const { store, appId, installDir } = entry.installed;
  // Keyed by game so a stale answer for a previous game is never shown (no sync reset needed).
  const key = `${store}:${appId}:${installDir}`;
  const [loaded, setLoaded] = useState<{ key: string; runnerLabel: string } | null>(null);
  useEffect(() => {
    if (store !== 'gog' && store !== 'epic') return;
    let live = true;
    void Promise.resolve(window.loadkit?.launchProfile?.view(store, appId, installDir)).then((view) => {
      const current = view?.runners.find((r) => r.current);
      if (live && current?.label) setLoaded({ key, runnerLabel: current.label });
    }).catch(() => {});
    return () => { live = false; };
  }, [store, appId, installDir, key, refreshKey]);
  return loaded && loaded.key === key ? { runnerLabel: loaded.runnerLabel } : null;
}
