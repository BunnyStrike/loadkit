import { useEffect, useState } from 'react';
import type { RigResultsResponse } from '@shared/bench-types';

/**
 * This machine's benchmark results for one game (window.loadkit.benchmark.results), for the
 * "On this rig" readout, Home's banner and fps pills on tiles.
 *
 * The answer is stored WITH the slug it belongs to, so a component reused for another game
 * never shows the previous game's numbers while the next answer loads: misattributing measured
 * evidence to the wrong game is worse than showing nothing. `null` while loading. No bridge (an
 * older preload, or a test without one) reads as 'unavailable', decided at render time.
 */
export function useRigResults(gameSlug: string | null | undefined): RigResultsResponse | null {
  const [fetched, setFetched] = useState<{ slug: string; res: RigResultsResponse } | null>(null);
  const hasApi = Boolean(window.loadkit?.benchmark?.results);
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.benchmark?.results;
    if (!api || !gameSlug) return;
    api(gameSlug)
      .then((r) => { if (live) setFetched({ slug: gameSlug, res: r }); })
      .catch(() => { if (live) setFetched({ slug: gameSlug, res: { status: 'unavailable' } }); });
    return () => { live = false; };
  }, [gameSlug]);
  if (!gameSlug) return null;
  if (!hasApi) return { status: 'unavailable' };
  return fetched?.slug === gameSlug ? fetched.res : null;
}
