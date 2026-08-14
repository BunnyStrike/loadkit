/**
 * Translates a wheel gesture on a horizontal shelf track into a `scrollLeft` delta. Shelves hide
 * their native scrollbar (Shelf.tsx) and normally only move via D-pad focus (useFocusScroll's
 * center-scroll) — without this, a plain mouse wheel over a horizontal-only track does nothing,
 * because there's no vertical overflow for the browser's default wheel handling to catch.
 *
 * Reads whichever axis dominates the gesture (a real mouse wheel is a pure `deltaY`; a trackpad's
 * two-finger swipe is rarely EXACTLY diagonal) and, only when vertical wins AND the track actually
 * has horizontal overflow to spend it on, returns the raw `deltaY` to add to `scrollLeft`. Returns
 * `null` when the caller should leave the event alone (let it bubble/scroll the page vertically as
 * normal) — a track with nothing to scroll, or a gesture that's already mostly horizontal.
 *
 * Pure so it's unit-testable without a real DOM track or jsdom scroll geometry.
 */
export function horizontalWheelDelta(deltaX: number, deltaY: number, canScrollHorizontally: boolean): number | null {
  if (!canScrollHorizontally) return null;
  if (Math.abs(deltaY) <= Math.abs(deltaX)) return null;
  return deltaY;
}
