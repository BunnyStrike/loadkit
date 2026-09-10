import type { NavIntent } from '@shared/types';

const DIRECT_FRACTION = 0.16;
const FALLBACK_FRACTION = 0.4;

export type ScrollIntent = Extract<NavIntent,
  'scrollUp' | 'scrollDown' | 'scrollLeft' | 'scrollRight' | 'pageUp' | 'pageDown'>;

function reducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  catch { return false; }
}

function focusedNode(): HTMLElement | null {
  return document.querySelector('.is-focused');
}

function viewportFor(horizontal: boolean): HTMLElement | null {
  const focused = focusedNode();
  if (horizontal) {
    const track = focused?.closest('[data-shelf-track]') as HTMLElement | null;
    if (track && track.scrollWidth > track.clientWidth) return track;
  }
  return (focused?.closest('[data-scroll-viewport]')
    ?? document.querySelector('[data-scroll-viewport]')) as HTMLElement | null;
}

export function scrollForIntent(intent: ScrollIntent): boolean {
  const horizontal = intent === 'scrollLeft' || intent === 'scrollRight';
  const viewport = viewportFor(horizontal);
  if (!viewport || typeof viewport.scrollBy !== 'function') return false;
  const sign = intent === 'scrollUp' || intent === 'scrollLeft' || intent === 'pageUp' ? -1 : 1;
  const page = intent === 'pageUp' || intent === 'pageDown';
  const amount = (horizontal ? viewport.clientWidth : viewport.clientHeight) * (page ? 1 : DIRECT_FRACTION) * sign;
  viewport.scrollBy({
    left: horizontal ? amount : 0,
    top: horizontal ? 0 : amount,
    behavior: reducedMotion() ? 'instant' : 'smooth',
  });
  return true;
}

export function fallbackScroll(direction: Extract<NavIntent, 'up' | 'down' | 'left' | 'right'>): boolean {
  const horizontal = direction === 'left' || direction === 'right';
  const viewport = viewportFor(horizontal);
  if (!viewport || typeof viewport.scrollBy !== 'function') return false;
  const sign = direction === 'up' || direction === 'left' ? -1 : 1;
  const amount = (horizontal ? viewport.clientWidth : viewport.clientHeight) * FALLBACK_FRACTION * sign;
  viewport.scrollBy({
    left: horizontal ? amount : 0,
    top: horizontal ? 0 : amount,
    behavior: reducedMotion() ? 'instant' : 'smooth',
  });
  return true;
}

export function viewportOverflows(): boolean {
  const viewport = viewportFor(false);
  if (!viewport) return false;
  return viewport.scrollHeight > viewport.clientHeight || viewport.scrollWidth > viewport.clientWidth;
}
