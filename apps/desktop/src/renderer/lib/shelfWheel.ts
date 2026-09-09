/**
 * Translates a wheel gesture on a horizontal shelf track into a `scrollLeft` delta. Shelves hide
 * their native scrollbar (Shelf.tsx) and normally only move via D-pad focus (useFocusScroll's
 * center-scroll) — without this, a plain mouse wheel over a horizontal-only track does nothing,
 * because there's no vertical overflow for the browser's default wheel handling to catch.
 *
 * Reads whichever axis dominates the gesture (a real mouse wheel is a pure `deltaY`; a trackpad's
 * two-finger swipe is rarely EXACTLY diagonal) and, only when vertical wins AND the track has
 * somewhere to go in that direction, returns the raw `deltaY` to add to `scrollLeft`. Returns
 * `null` when the caller should leave the event alone (let it bubble/scroll the page vertically as
 * normal): a track with nothing to scroll, a gesture that's already mostly horizontal, or — the
 * escape hatch — a track already AT the end this gesture would push it past.
 *
 * Pure so it's unit-testable without a real DOM track or jsdom scroll geometry.
 */
/** How close to an end counts as being AT it. Smooth scrolling leaves sub-pixel positions, and
 *  a strict comparison would miss the end and keep the wheel trapped exactly where the user is
 *  trying to escape it. */
const EDGE_EPSILON = 1;

export function horizontalWheelDelta(
  deltaX: number,
  deltaY: number,
  track: { scrollLeft: number; scrollWidth: number; clientWidth: number },
): number | null {
  const maxScroll = track.scrollWidth - track.clientWidth;
  if (maxScroll <= 0) return null;                          // nothing to spend the gesture on
  if (Math.abs(deltaY) <= Math.abs(deltaX)) return null;    // already a horizontal gesture

  // Hand the gesture back once the track is at the end it would be pushed past, so the page
  // scrolls on. Without this the shelf claimed EVERY vertical wheel for as long as it
  // overflowed and preventDefault()'d the page — and with shelves filling the Library screen,
  // that made everything below them unreachable with a mouse. Measured before the fix: one
  // wheel-down over the Entertainment shelf moved it 66px sideways and the page not at all.
  const atStart = track.scrollLeft <= EDGE_EPSILON;
  const atEnd = track.scrollLeft >= maxScroll - EDGE_EPSILON;
  if (deltaY > 0 && atEnd) return null;
  if (deltaY < 0 && atStart) return null;

  return deltaY;
}
