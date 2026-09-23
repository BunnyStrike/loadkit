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
type ResultsApi = (gameSlug: string) => Promise<RigResultsResponse>;

/** How long one answer is reused. Home asks for the same game from the banner and its tile, and
 *  again on every return to Home; each ask scans the bundle directory in the main process. A
 *  new benchmark run recreates the window, which clears this, so a fresh result is never hidden. */
export const RESULTS_REUSE_MS = 60_000;

/** Per bridge function (a test's mock gets its own), per slug: the in-flight or recent answer. */
const answers = new WeakMap<ResultsApi, Map<string, { at: number; promise: Promise<RigResultsResponse> }>>();

function ask(api: ResultsApi, gameSlug: string): Promise<RigResultsResponse> {
  let bySlug = answers.get(api);
  if (!bySlug) { bySlug = new Map(); answers.set(api, bySlug); }
  const hit = bySlug.get(gameSlug);
  if (hit && Date.now() - hit.at < RESULTS_REUSE_MS) return hit.promise;
  const promise = api(gameSlug).catch((): RigResultsResponse => ({ status: 'unavailable' }));
  bySlug.set(gameSlug, { at: Date.now(), promise });
  return promise;
}

/** Drop the reused answer for one game, so the next ask reads the bundles again. Press Play calls
 *  this when a run's result arrives in a window that already asked about that game. */
export function forgetRigResults(gameSlug: string): void {
  const api = window.loadkit?.benchmark?.results;
  if (api) answers.get(api)?.delete(gameSlug);
}

export function useRigResults(gameSlug: string | null | undefined): RigResultsResponse | null {
  const [fetched, setFetched] = useState<{ slug: string; res: RigResultsResponse } | null>(null);
  const hasApi = Boolean(window.loadkit?.benchmark?.results);
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.benchmark?.results;
    if (!api || !gameSlug) return;
    ask(api, gameSlug).then((r) => { if (live) setFetched({ slug: gameSlug, res: r }); });
    return () => { live = false; };
  }, [gameSlug]);
  if (!gameSlug) return null;
  if (!hasApi) return { status: 'unavailable' };
  return fetched?.slug === gameSlug ? fetched.res : null;
}
