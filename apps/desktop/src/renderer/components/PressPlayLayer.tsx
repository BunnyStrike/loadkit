import { useEffect, useLayoutEffect, useRef } from 'react';
import { useAtom } from 'jotai';
import { doesFocusableExist, getCurrentFocusKey, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkReveal as Reveal } from '@shared/bench-types';
import { pressPlayAtom } from '../lib/pressPlay';
import { forgetRigResults } from '../lib/useRigResults';
import { BenchmarkReveal } from './BenchmarkReveal';
import { PressPlaySheet } from './PressPlaySheet';

/**
 * Press Play above the routes: the confirm sheet when a page asks for it (pressPlayAtom), and the
 * result reveal when this window was created by a run coming back (takeReveal on mount). Closing
 * either returns focus to whatever had it before it opened.
 */
export function PressPlayLayer() {
  const [state, setState] = useAtom(pressPlayAtom);

  useEffect(() => {
    const take = window.loadkit?.benchmark?.takeReveal;
    if (typeof take !== 'function') return;
    let live = true;
    take().then((r) => {
      if (!live || !r) return;
      forgetRigResults(r.gameSlug);
      setState({ kind: 'reveal', reveal: r });
    }).catch(() => {});
    return () => { live = false; };
  }, [setState]);

  // Layout effect: it runs before the sheet's own effects move focus into it, so what it reads is
  // still the page's focus.
  const returnTo = useRef<string | null>(null);
  const open = state !== null;
  useLayoutEffect(() => {
    if (open) {
      returnTo.current = getCurrentFocusKey() ?? null;
      return;
    }
    const key = returnTo.current;
    returnTo.current = null;
    if (key && doesFocusableExist(key)) setFocus(key);
  }, [open]);

  if (!state) return null;
  const showReveal = (reveal: Reveal) => {
    forgetRigResults(reveal.gameSlug);
    setState({ kind: 'reveal', reveal });
  };
  if (state.kind === 'sheet') {
    return <PressPlaySheet key={state.gameSlug} gameSlug={state.gameSlug} gameName={state.gameName}
      onClose={() => setState(null)} onRan={showReveal} />;
  }
  const { reveal } = state;
  return <BenchmarkReveal reveal={reveal} onDone={() => setState(null)}
    onRunAgain={() => setState({ kind: 'sheet', gameSlug: reveal.gameSlug, gameName: reveal.gameName })} />;
}
