import { useCallback } from 'react';
import { useAtomValue } from 'jotai';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { modalityAtom } from '../input/inputMode';

/**
 * Hover-to-focus: mousing over a focusable tile assigns it Norigin's spatial-navigation focus,
 * so the hero crossfade + center-scroll (useFocusScroll) follow the pointer exactly the way they
 * already follow the D-pad, and Enter/gamepad-A activates whatever's under the mouse without a
 * click first. Returns a stable `onMouseEnter` handler bound to the caller's OWN focusKey (each
 * tile/button calls this with the focusKey `useFocusable` gave IT, never a shared/root one).
 *
 * GATED ON THE MOUSE ACTUALLY DRIVING. The previous comment here claimed this hook "can't fight
 * controller or keyboard navigation" because `mouseenter` is a real-pointer-only event. That
 * claim was too strong to rely on: `mouseenter` fires when the pointer/element BOUNDARY is
 * crossed, and a moving cursor is only one way to cross it.
 *
 * What is actually measured (Chromium 140, 2026-09-09): a PROGRAMMATIC scroll under a parked
 * cursor does NOT fire `mouseenter` — so `useFocusScroll`'s own centering cannot, by itself,
 * make a tile steal focus. What is NOT ruled out is a real cursor that is genuinely being moved,
 * which is the live situation on a Steam Machine whenever Steam is feeding the DESKTOP layout
 * instead of a gamepad one (a state this project has already hit and has an open action for).
 * There, a "D-pad" press arrives as an arrow key while the trackpad nudges a real pointer across
 * the tiles, and each nudge would drag focus back to whatever is under it.
 *
 * So the gate is a correctness fix on its own terms — a controller or keyboard session should
 * never have its focus taken by a pointer that is not the thing the user is driving — and a
 * CANDIDATE fix for the reported "it goes down and then springs back up with the d-pad", not a
 * confirmed one. That report is unverified on hardware; see the loadkit board.
 *
 * Nothing gets stuck: picking the mouse back up fires a real mousemove, which flips the modality,
 * and hover-to-focus resumes on the very next event.
 */
export function useHoverFocus(focusKey: string): () => void {
  const modality = useAtomValue(modalityAtom);
  return useCallback(() => {
    if (modality !== 'mouse') return;
    setFocus(focusKey);
  }, [focusKey, modality]);
}
