import { describe, it, expect } from 'vitest';
import { horizontalWheelDelta } from './shelfWheel';

describe('horizontalWheelDelta', () => {
  it('returns the vertical delta when the gesture is mostly vertical and the track can scroll', () => {
    expect(horizontalWheelDelta(0, 120, true)).toBe(120);
    expect(horizontalWheelDelta(0, -80, true)).toBe(-80);
  });

  it('returns null when the track has no horizontal overflow to spend it on', () => {
    expect(horizontalWheelDelta(0, 120, false)).toBeNull();
  });

  it('returns null when the gesture is already mostly horizontal (leave native scroll alone)', () => {
    expect(horizontalWheelDelta(150, 40, true)).toBeNull();
  });

  it('returns null on an exact tie (deltaY does not strictly dominate)', () => {
    expect(horizontalWheelDelta(60, 60, true)).toBeNull();
  });

  it('returns null for a no-op wheel event (both deltas zero)', () => {
    expect(horizontalWheelDelta(0, 0, true)).toBeNull();
  });
});
