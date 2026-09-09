import { describe, it, expect } from 'vitest';
import { horizontalWheelDelta } from './shelfWheel';

/** A track 1000px wide showing 400px, so scrollLeft runs 0..600. */
const at = (scrollLeft: number) => ({ scrollLeft, scrollWidth: 1000, clientWidth: 400 });
const noOverflow = { scrollLeft: 0, scrollWidth: 400, clientWidth: 400 };

describe('horizontalWheelDelta', () => {
  it('returns the vertical delta mid-track when the gesture is mostly vertical', () => {
    expect(horizontalWheelDelta(0, 120, at(300))).toBe(120);
    expect(horizontalWheelDelta(0, -80, at(300))).toBe(-80);
  });

  it('returns null when the track has no horizontal overflow to spend it on', () => {
    expect(horizontalWheelDelta(0, 120, noOverflow)).toBeNull();
  });

  it('returns null when the gesture is already mostly horizontal (leave native scroll alone)', () => {
    expect(horizontalWheelDelta(150, 40, at(300))).toBeNull();
  });

  it('returns null on an exact tie (deltaY does not strictly dominate)', () => {
    expect(horizontalWheelDelta(60, 60, at(300))).toBeNull();
  });

  it('returns null for a no-op wheel event (both deltas zero)', () => {
    expect(horizontalWheelDelta(0, 0, at(300))).toBeNull();
  });

  // THE FIX. Measured before it: pointer over the Entertainment shelf, one wheel-down — the
  // shelf moved 66px sideways and the page did not move at all (the CLOUD GAMES heading stayed
  // at y=143). With shelves filling the Library screen, everything below them was unreachable
  // with a mouse.
  it('hands the gesture back at the right end so the page can scroll on', () => {
    expect(horizontalWheelDelta(0, 120, at(600))).toBeNull();
  });

  it('hands the gesture back at the left end when scrolling up', () => {
    expect(horizontalWheelDelta(0, -120, at(0))).toBeNull();
  });

  // Being AT an end must not strand the shelf: the other direction still works.
  it('still scrolls away from an end', () => {
    expect(horizontalWheelDelta(0, -120, at(600))).toBe(-120);
    expect(horizontalWheelDelta(0, 120, at(0))).toBe(120);
  });

  // Sub-pixel scroll positions are normal after a smooth scroll; a strict === would miss the
  // end and re-trap the wheel exactly where the user is trying to escape it.
  it('treats a sub-pixel distance from an end as being at it', () => {
    expect(horizontalWheelDelta(0, 120, at(599.4))).toBeNull();
    expect(horizontalWheelDelta(0, -120, at(0.6))).toBeNull();
  });
});
