import { useCallback } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';

/**
 * Hover-to-focus: mousing over a focusable tile assigns it Norigin's spatial-navigation focus,
 * so the hero crossfade + center-scroll (useFocusScroll) follow the pointer exactly the way they
 * already follow the D-pad, and Enter/gamepad-A activates whatever's under the mouse without a
 * click first. Returns a stable `onMouseEnter` handler bound to the caller's OWN focusKey (each
 * tile/button calls this with the focusKey `useFocusable` gave IT, never a shared/root one).
 *
 * This can't fight controller or keyboard navigation: `mouseenter` is a real-pointer-only DOM
 * event — it never fires from a `keydown`/gamepad-poll-driven synthetic key or from Norigin's own
 * `setFocus` calls elsewhere, so this is purely additive on top of the existing spatial-nav tree,
 * not a replacement for it. Non-pointer input keeps moving focus exactly as it did before.
 */
export function useHoverFocus(focusKey: string): () => void {
  return useCallback(() => { setFocus(focusKey); }, [focusKey]);
}
