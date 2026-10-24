import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Who answers the bumpers (L1/R1, and `[` / `]` on a keyboard). A small stack: the most recent
 * handler wins, and removing it hands the bumpers back to the one below.
 *
 * App.tsx registers the top-level handler (Library / Games / Apps / Guides) as a BASE entry, so
 * it always sits at the bottom whatever order effects happen to run in. A screen with tabs of
 * its own (a game's page) pushes a handler while it is mounted and the bumpers move its tabs
 * instead of leaving the screen.
 */
export type TabHandler = (dir: -1 | 1) => void;

const stack: TabHandler[] = [];

/** Register a handler; the returned function removes exactly that registration (safe to call twice). */
export function pushTabHandler(handler: TabHandler, opts: { base?: boolean } = {}): () => void {
  const entry: TabHandler = (dir) => handler(dir);
  if (opts.base) stack.unshift(entry); else stack.push(entry);
  return () => {
    const at = stack.indexOf(entry);
    if (at !== -1) stack.splice(at, 1);
  };
}

/** Send a bumper press to whoever is on top. */
export function dispatchTab(dir: -1 | 1): void {
  stack[stack.length - 1]?.(dir);
}

/** Own the bumpers while the calling component is mounted (and `enabled`). */
export function useTabHandler(handler: TabHandler, enabled = true): void {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; });
  useEffect(() => {
    if (!enabled) return;
    return pushTabHandler((dir) => latest.current(dir));
  }, [enabled]);
}
