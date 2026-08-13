import { atom } from 'jotai';

/**
 * The exact label of whichever hero quick action currently has focus (e.g. "Play", "Open",
 * "Details"), or null when none does — so ButtonHintBar can make the confirm hint read for the
 * hero instead of the screen-generic default. Carrying the LABEL itself (not a fixed
 * 'play'/'details' tag) matters because the hero's primary action's label is dynamic — it reads
 * "Play" only once an already-installed entry is confirmed, "Open" otherwise (see
 * FeaturedHero.tsx) — so the hint has to be able to track that same live value, not a static
 * per-button tag that could drift from what's actually on screen.
 *
 * Mirrors focusedEntryAtom (lib/focusedEntry.ts): a plain jotai atom is the established way this
 * app bridges Norigin focus state out to a component (App/ButtonHintBar) that isn't itself in
 * the focus tree.
 */
export const heroActionFocusAtom = atom<string | null>(null);
