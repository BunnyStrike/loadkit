import { expectsController } from '../input/noControllerHint';
import { useStore } from 'jotai';
import { modalityAtom, platformAtom, sawNonGamepadInputAtom } from '../input/inputMode';
import { useCallback, useEffect, useRef } from 'react';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import { centerScroll } from './focusScroll';

function prefersReducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  catch { return false; }
}

function scroll(el: Element, opts: { top?: number; left?: number; smooth: boolean }): void {
  if (typeof (el as HTMLElement).scrollTo !== 'function') return; // jsdom / non-scrollable
  (el as HTMLElement).scrollTo({ ...opts, behavior: opts.smooth ? 'smooth' : 'auto' });
}

/**
 * Returns a stable controller-only `onFocus` handler that keeps the focused node centered:
 *  - vertically inside its nearest `[data-scroll-viewport]` (below a sticky
 *    `[data-hero]`, if present, so the hero never covers the focused row)
 *  - horizontally inside its nearest `[data-shelf-track]`
 * Rapid focus moves are coalesced with rAF so a fast D-pad run stays smooth — but the pending-frame
 * ref lives in this hook instance, i.e. per tile, not shared across every tile in the list. Moving
 * focus across several tiles inside one frame still lands correctly: each tile schedules its own
 * rAF callback on focus, and they run in registration (focus) order, so the last-focused tile's
 * callback runs last and its centering calculation wins.
 */
export function useFocusScroll(): (layout: FocusableComponentLayout) => void {
  const store = useStore();
  const controllerDriving = useCallback(() => store.get(modalityAtom) === 'gamepad' || (
    store.get(modalityAtom) === 'mouse' && !store.get(sawNonGamepadInputAtom) && expectsController(store.get(platformAtom))
  ), [store]);
  const raf = useRef<number | null>(null);
  useEffect(() => () => {
    if (raf.current != null) cancelAnimationFrame(raf.current);
  }, []);
  return useCallback((layout: FocusableComponentLayout) => {
    if (!controllerDriving()) return;
    const node = layout.node as HTMLElement | undefined;
    if (!node) return;
    if (raf.current != null) cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      if (!controllerDriving()) return;
      const smooth = !prefersReducedMotion();
      const nr = node.getBoundingClientRect();

      const viewport = node.closest('[data-scroll-viewport]') as HTMLElement | null;
      if (viewport) {
        const vr = viewport.getBoundingClientRect();
        const hero = viewport.querySelector('[data-hero]') as HTMLElement | null;
        const insetTop = hero ? hero.offsetHeight : 0;
        const bandCenterY = vr.top + insetTop + (vr.height - insetTop) / 2;
        const nodeCenterY = nr.top + nr.height / 2;
        const max = viewport.scrollHeight - viewport.clientHeight;
        scroll(viewport, { top: centerScroll(viewport.scrollTop, nodeCenterY, bandCenterY, max), smooth });
      }

      const track = node.closest('[data-shelf-track]') as HTMLElement | null;
      if (track) {
        const tr = track.getBoundingClientRect();
        const bandCenterX = tr.left + tr.width / 2;
        const nodeCenterX = nr.left + nr.width / 2;
        const max = track.scrollWidth - track.clientWidth;
        scroll(track, { left: centerScroll(track.scrollLeft, nodeCenterX, bandCenterX, max), smooth });
      }
    });
  }, [controllerDriving]);
}
