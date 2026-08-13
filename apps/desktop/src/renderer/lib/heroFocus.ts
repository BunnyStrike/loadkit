import { atom } from 'jotai';

/**
 * Which hero quick action (if any) currently has focus, so App.tsx can make ButtonHintBar read
 * for the hero (e.g. "A = Play") instead of the screen-generic default. Mirrors focusedEntryAtom
 * (lib/focusedEntry.ts): a plain jotai atom is the established way this app bridges Norigin
 * focus state out to a component (App/ButtonHintBar) that isn't itself in the focus tree.
 */
export const heroActionFocusAtom = atom<'play' | 'details' | null>(null);
